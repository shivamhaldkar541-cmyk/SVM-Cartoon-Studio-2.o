const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function sampleProject(uid, createdDate) {
  return {
    userId: uid,
    title: "Starlight Lantern Adventure",
    language: "hi",
    aspectRatio: "16:9",
    visualStyle: "ghibli-fantasy",
    storyPrompt: "A young boy and a spirit fox search for a floating lantern.",
    characters: [
      {
        id: "char_1",
        name: "Aarav",
        role: "Hero",
        appearance: "8-year-old boy wearing plum-purple cloak and glowing star brooch",
        colorPalette: ["#7c3aed", "#fef3c7", "#f59e0b"],
      },
    ],
    scenes: [
      {
        id: "scene_1",
        order: 0,
        title: "Scene 1: Whispering Valley",
        narration: "Beneath twilight skies, Aarav lifted the golden lantern.",
        visualPrompt: "Wide Ghibli fantasy valley at dusk with glowing lanterns",
        mood: "sunset",
        durationSec: 6,
        voiceId: "ananya",
      },
    ],
    musicTrackId: "magical-breeze",
    musicTrackName: "Magical Flute Breeze",
    voiceVolume: 1.0,
    musicVolume: 0.25,
    createdAt: createdDate,
    updatedAt: createdDate,
  };
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user cannot list, read, or create projects", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("projects").get()
  );
  await assertFails(
    unauthDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("projects")
      .doc("proj_1")
      .set(sampleProject(ALICE_UID, new Date(Date.now() - 1000)))
  );
});

test("Owner can create, list, partially update, and delete project matching Kotlin schema", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = new Date(Date.now() - 10000);
  const projRef = aliceDb
    .collection("users")
    .doc(ALICE_UID)
    .collection("projects")
    .doc("proj_1");

  // Empty subcollection list succeeds
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("projects").get()
  );

  // Create without @DocumentId id key
  await assertSucceeds(projRef.set(sampleProject(ALICE_UID, created)));

  // Partial update preserves userId and createdAt
  await assertSucceeds(
    projRef.update({
      title: "Updated Cartoon Tale",
      musicVolume: 0.4,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Delete succeeds
  await assertSucceeds(projRef.delete());
});

test("Cross-user read, write, list, and delete are denied", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context
      .firestore()
      .collection("users")
      .doc(BOB_UID)
      .collection("projects")
      .doc("bob_proj")
      .set(sampleProject(BOB_UID, new Date(Date.now() - 10000)));
  });

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobRef = aliceDb
    .collection("users")
    .doc(BOB_UID)
    .collection("projects")
    .doc("bob_proj");

  await assertFails(
    aliceDb.collection("users").doc(BOB_UID).collection("projects").get()
  );
  await assertFails(bobRef.get());
  await assertFails(bobRef.update({ title: "Hijacked" }));
  await assertFails(bobRef.delete());
});

test("Security invariants block ghost fields, immutable mutation, future timestamps, and bad enums", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = new Date(Date.now() - 10000);
  const col = aliceDb.collection("users").doc(ALICE_UID).collection("projects");

  // Ghost field / @DocumentId 'id' rejected on create
  await assertFails(
    col.doc("proj_bad_id").set({ ...sampleProject(ALICE_UID, created), id: "proj_bad_id" })
  );
  await assertFails(
    col.doc("proj_ghost").set({ ...sampleProject(ALICE_UID, created), isVerified: true })
  );

  // Tampered future timestamp rejected
  await assertFails(
    col.doc("proj_future").set(sampleProject(ALICE_UID, new Date(Date.now() + 60000)))
  );

  // Invalid aspectRatio / visualStyle rejected
  await assertFails(
    col.doc("proj_ratio").set({ ...sampleProject(ALICE_UID, created), aspectRatio: "4:3" })
  );
  await assertFails(
    col.doc("proj_style").set({ ...sampleProject(ALICE_UID, created), visualStyle: "unknown" })
  );

  // Volume out of bounds rejected
  await assertFails(
    col.doc("proj_vol").set({ ...sampleProject(ALICE_UID, created), voiceVolume: 3.0 })
  );

  // Valid doc created, then reject createdAt mutation
  await assertSucceeds(col.doc("proj_ok").set(sampleProject(ALICE_UID, created)));
  await assertFails(
    col.doc("proj_ok").update({
      createdAt: new Date(Date.now() - 2000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );
});
