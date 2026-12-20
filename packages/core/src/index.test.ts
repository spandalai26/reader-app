import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextSyncCursor } from "./index.ts";

describe("nextSyncCursor", () => {
  it("advances cursor when incoming max sequence is greater", () => {
    assert.equal(nextSyncCursor(10, 42), 42);
  });

  it("keeps current cursor when incoming max sequence is smaller or equal", () => {
    assert.equal(nextSyncCursor(42, 42), 42);
    assert.equal(nextSyncCursor(42, 15), 42);
  });
});
