import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { toPublicProperty } from "../src/utils/publicProperty.js";

describe("toPublicProperty tour links", () => {
  test("rewrites a stored Render tour link to the public API host", () => {
    const previousEnv = process.env.NODE_ENV;
    const previousBase = process.env.TOUR_BUILDER_PUBLIC_URL;
    process.env.NODE_ENV = "production";
    process.env.TOUR_BUILDER_PUBLIC_URL = "https://api.vhome.ge";
    try {
      const out = toPublicProperty(
        {
          _id: "1",
          title: "t",
          tourLink: "https://vrgeorgia-api.onrender.com/v/6f4bf00e-7868-416f-a9d5-b432dc73879c",
        },
        { view: "list" }
      );
      assert.equal(
        out.tourLink,
        "https://api.vhome.ge/v/6f4bf00e-7868-416f-a9d5-b432dc73879c"
      );
    } finally {
      process.env.NODE_ENV = previousEnv;
      if (previousBase === undefined) delete process.env.TOUR_BUILDER_PUBLIC_URL;
      else process.env.TOUR_BUILDER_PUBLIC_URL = previousBase;
    }
  });
});