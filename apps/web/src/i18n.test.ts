import { describe, expect, it } from "vitest";
import { strings } from "./i18n";

describe("listener strings", () => {
  it("covers the first languages and falls back sensibly", () => {
    expect(strings("es").tuneIn).toBe("Escuchar");
    expect(strings("pt-BR").tuneIn).toBe("Ouvir");
    expect(strings("de-AT").stop).toBe("Stopp");
    expect(strings("xx").tuneIn).toBe("Tune in");
  });
});
