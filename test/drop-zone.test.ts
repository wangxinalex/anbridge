import test from "node:test";
import assert from "node:assert/strict";
import { bindDropZone } from "../src/drop-zone";

test("accepts files only over the enabled drop zone and prevents browser navigation", () => {
  const page = new EventTarget();
  const zone = new EventTarget() as HTMLElement;
  const classes = new Set<string>();
  Object.defineProperty(zone, "classList", {
    value: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
    },
  });
  let enabled = true;
  const received: File[][] = [];
  bindDropZone(
    zone,
    page,
    () => enabled,
    (files) => received.push(files),
  );
  const file = { name: "photo.png" } as File;
  const event = (type: string) =>
    Object.assign(new Event(type, { cancelable: true }), {
      dataTransfer: { types: ["Files"], files: [file], dropEffect: "none" },
    });
  const over = event("dragover");
  zone.dispatchEvent(over);
  assert.equal(over.defaultPrevented, true);
  assert.equal(classes.has("drag-over"), true);
  zone.dispatchEvent(event("drop"));
  assert.deepEqual(received, [[file]]);
  assert.equal(classes.has("drag-over"), false);
  enabled = false;
  zone.dispatchEvent(event("drop"));
  assert.equal(received.length, 1);
  const outsideDrop = event("drop");
  page.dispatchEvent(outsideDrop);
  assert.equal(outsideDrop.defaultPrevented, true);
});
