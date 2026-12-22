import { describe, expect, it } from "vitest";
import { readBox, slotsFor } from "./box.ts";

const box = (cpus: number, gb: number) => ({
  cpus,
  memoryBytes: gb * 1024 ** 3,
});

describe("slots", () => {
  it.each([
    // The Sprite of today, the smallest, and bigger ones, with no setting.
    [8, 8, { tasks: 2, heavy: 2 }],
    [1, 1, { tasks: 1, heavy: 1 }],
    [2, 4, { tasks: 1, heavy: 1 }],
    [16, 16, { tasks: 6, heavy: 3 }],
    [8, 64, { tasks: 2, heavy: 2 }],
  ])("a box with %i CPUs and %i GB", (cpus, gb, slots) => {
    expect(slotsFor(box(cpus, gb))).toEqual(slots);
  });

  it("lowers them to the caps, and never raises them", () => {
    expect(slotsFor(box(16, 16), { maxTasks: 2, maxHeavy: 1 })).toEqual({
      tasks: 2,
      heavy: 1,
    });
    expect(slotsFor(box(8, 8), { maxTasks: 99, maxHeavy: 99 })).toEqual({
      tasks: 2,
      heavy: 2,
    });
  });

  it("reads this machine", () => {
    const { cpus, memoryBytes } = readBox();
    expect(cpus).toBeGreaterThan(0);
    expect(memoryBytes).toBeGreaterThan(1024 ** 3);
  });
});
