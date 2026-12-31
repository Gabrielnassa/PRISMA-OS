import { describe, expect, it } from "vitest";
import { usageProblem } from "../../src/lib/partners";

describe("por que a pessoa não pode aparecer", () => {
  const term = (
    startsOn: string,
    endsOn: string | null,
    channels = ["organico"],
    closedReason: null | "revogada" = null,
  ) => ({
    startsOn,
    endsOn,
    channels,
    closedReason,
  });
  it("cobre falta, prazo, canal, revogação e autorização sobreposta", () => {
    const on = "2026-12-20";
    expect(usageProblem([], "organico", on)).toContain("não há autorização");
    expect(usageProblem([term("2026-01-01", null)], "organico", on)).toBeNull();
    expect(usageProblem([term("2026-01-01", "2026-12-20")], "organico", on)).toBeNull();
    expect(usageProblem([term("2026-01-01", "2026-12-19")], "organico", on)).toContain("vale até 19/12/2026");
    expect(usageProblem([term("2027-01-01", null)], "organico", on)).toContain("começa em 01/01/2027");
    expect(usageProblem([term("2026-01-01", null)], "anuncios", on)).toContain("não inclui anúncios");
    expect(usageProblem([term("2026-01-01", null, ["organico"], "revogada")], "organico", on)).toContain("revogou");
    // A vencida não atrapalha quando há outra em vigor.
    expect(usageProblem([term("2025-01-01", "2025-06-01"), term("2026-01-01", null)], "organico", on)).toBeNull();
  });
});
