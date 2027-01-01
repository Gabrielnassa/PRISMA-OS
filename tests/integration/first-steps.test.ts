import { describe, expect, it } from "vitest";
import { ForbiddenError } from "../../src/server/errors";
import { createClient } from "../../src/server/services/clients";
import { firstSteps, hideFirstSteps } from "../../src/server/services/first-steps";
import { getOrganization, updateOrganization } from "../../src/server/services/organizations";
import { addMember, newOrg } from "./helpers";

const done = async (auth: Parameters<typeof firstSteps>[0]) =>
  (await firstSteps(auth))!.filter((s) => s.done).map((s) => s.id);

describe("primeiros passos da agência", () => {
  it("marca sozinho o que já existe e só aparece para a administração", async () => {
    const { owner } = await newOrg();
    const before = await done(owner);
    expect(before).not.toContain("client");
    expect((await firstSteps(owner))!.find((s) => s.id === "account")!.href).toBe("/integracoes#redes");
    await createClient(owner, { name: "Clínica Aurora" });
    const editor = await addMember(owner, "editor");
    expect(await done(owner)).toEqual(expect.arrayContaining(["client", "team"]));
    expect(await firstSteps(editor)).toBeNull();
    await expect(hideFirstSteps(editor)).rejects.toThrow(ForbiddenError);
  });

  it("esconder vale para sempre e não mexe nas outras configurações", async () => {
    const { owner } = await newOrg();
    await updateOrganization(owner, { name: "Agência", globalContext: "", requireDistinctApprover: true });
    await hideFirstSteps(owner);
    await updateOrganization(owner, { name: "Agência 2", globalContext: "", requireDistinctApprover: true });
    expect(await firstSteps(owner)).toBeNull();
    expect((await getOrganization(owner)).settings).toEqual({ requireDistinctApprover: true, firstStepsHidden: true });
  });
});
