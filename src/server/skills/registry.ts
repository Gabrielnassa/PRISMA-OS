import { adCreativesSkill } from "./ad-creatives";
import { artDirectorSkill } from "./art-director";
import { consultantReportSkill, consultantSkill, specialistSkills } from "./consultant";
import { copywriterSkill } from "./copywriter";
import { editorialSkill } from "./editorial";
import { ideasSkill } from "./ideas";
import { reviewerSkill } from "./reviewer";
import { trafficDiagnosisSkill } from "./traffic-diagnosis";
import type { SkillMeta } from "./types";

export { artDirectorSkill, copywriterSkill, editorialSkill, ideasSkill, reviewerSkill };

/** Skills implementadas nesta versão (exibidas em Agentes e skills). */
export const SKILLS: SkillMeta[] = [
  editorialSkill,
  ideasSkill,
  copywriterSkill,
  artDirectorSkill,
  reviewerSkill,
  consultantSkill,
  ...Object.values(specialistSkills),
  consultantReportSkill,
  trafficDiagnosisSkill,
  adCreativesSkill,
];

export function findSkill(id: string): SkillMeta | undefined {
  return SKILLS.find((s) => s.id === id);
}
