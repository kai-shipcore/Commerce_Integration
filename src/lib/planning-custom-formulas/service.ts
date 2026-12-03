import { z } from "zod";
import { ValidationError } from "@/lib/errors";
import { FORMULA_IDS, MAX_FORMULA_LENGTH, MAX_FORMULA_ROWS, normalizeFormulaConfig, type FormulaConfig } from "@/lib/planning/custom-formulas";
import { PlanningCustomFormulasRepository } from "@/lib/planning-custom-formulas/repository";

const expression = z.string().max(MAX_FORMULA_LENGTH, `A formula can contain at most ${MAX_FORMULA_LENGTH} characters.`);
const columns = z.array(z.object({
  id: z.enum(FORMULA_IDS),
  enabled: z.boolean().optional(),
  name: z.string().optional(),
  formula: expression.optional(),
  overrides: z.record(z.string().max(200), expression).refine(
    (rows) => Object.keys(rows).length <= MAX_FORMULA_ROWS,
    `A formula column can contain at most ${MAX_FORMULA_ROWS.toLocaleString("en-US")} SKU entries.`,
  ).optional(),
})).max(FORMULA_IDS.length).refine(
  (items) => new Set(items.map((item) => item.id)).size === items.length,
  "Each formula column must appear only once.",
);

export const PlanningCustomFormulasService = {
  async get(): Promise<FormulaConfig> {
    return normalizeFormulaConfig(await PlanningCustomFormulasRepository.get());
  },

  async save(raw: unknown): Promise<FormulaConfig> {
    const result = columns.safeParse(raw);
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new ValidationError([issue.path.join("."), issue.message].filter(Boolean).join(": "));
    }
    const normalized = normalizeFormulaConfig(result.data);
    await PlanningCustomFormulasRepository.save(normalized);
    return normalized;
  },
};
