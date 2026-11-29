import { describe, expect, it } from "vitest";
import { detectSourceLanguage, parseSourceLanguage } from "../lib/source-language.js";

describe("detectSourceLanguage", () => {
  // Values of the audit row-34 fixture (original-synthetic-input.json).
  const SPANISH_FILE = ["Bienvenidos, todos.", "Aviso para {usuarios}.", "Usuarios y amigos."].join("\n");

  const ENGLISH_FILE = [
    "Welcome, everyone.",
    "Notice for {users}.",
    "Users and friends. Click Continue to proceed.",
  ].join("\n");

  it.each([
    ["Bienvenidos, todos."],
    ["Aviso para {usuarios}."],
    ["Usuarios y amigos."],
    ["No hay conexión."],
    ["El archivo API se guardó correctamente."],
  ])("reads Spanish when Spanish evidence outweighs English: %s", (text) => {
    expect(detectSourceLanguage(text)).toBe("es");
  });

  it.each([
    ["Welcome, everyone."],
    ["Save changes before closing."],
    ["The application failed to process the request."],
    ["Press the Save button to continue"],
    ["Users and friends"],
    ["X and Y coordinates"],
  ])("reads English when English evidence wins or ties: %s", (text) => {
    expect(detectSourceLanguage(text)).toBe("en");
  });

  it("reads a whole file from its values", () => {
    expect(detectSourceLanguage(SPANISH_FILE)).toBe("es");
    expect(detectSourceLanguage(ENGLISH_FILE)).toBe("en");
  });

  it("is case-insensitive", () => {
    expect(detectSourceLanguage("BIENVENIDOS, TODOS.")).toBe("es");
    expect(detectSourceLanguage("WELCOME, EVERYONE. PLEASE CLICK CONTINUE.")).toBe("en");
  });

  it.each([[""], ["   "], ["{count}"], ["12345"], ["OK"], [""], ["Lorem ipsum"]])(
    "falls back to en without evidence: %j",
    (text) => {
      expect(detectSourceLanguage(text)).toBe("en");
    }
  );

  it("counts distinct evidence, so repetition cannot outvote a vocabulary", () => {
    // One English word repeated five times is one piece of evidence; three
    // different Spanish words are three.
    expect(detectSourceLanguage("the the the the the el los para")).toBe("es");
    expect(detectSourceLanguage("el el el el el the and of")).toBe("en");
  });
});

describe("parseSourceLanguage", () => {
  it("returns undefined when the flag is absent, so the caller can infer", () => {
    expect(parseSourceLanguage(undefined)).toBeUndefined();
  });

  it.each([
    ["en", "en"],
    ["es", "es"],
    ["ES", "es"],
    [" en ", "en"],
  ])("accepts %j as %s", (input, expected) => {
    expect(parseSourceLanguage(input)).toBe(expected);
  });

  it.each(["fr", "spanish", "", "e"])("rejects %j instead of guessing a mode", (input) => {
    expect(() => parseSourceLanguage(input)).toThrow(/Unsupported --source-lang/);
  });
});
