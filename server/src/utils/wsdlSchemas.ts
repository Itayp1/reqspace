import { buildWsdlImport, VALIDATION_FORMAT, type OperationMeta, type ValidationSet, type WsdlImportPlan } from './wsdlImport';
import { ApiSchemaRepository, type IApiSchemaRecord } from '../repositories/ApiSchemaRepository';

/**
 * A stored WSDL (api_schemas row) brought back to life: the import plan rebuilt from the stored files (the sample
 * builder, the planned requests), and the upgrade of validation sets stored before format 2 (no output/faults).
 */

// A rebuild parses every document again: keep the last few, keyed by the stored content hash.
const plans = new Map<string, Promise<WsdlImportPlan>>();
const MAX_PLANS = 4;

export function planFor(schema: IApiSchemaRecord): Promise<WsdlImportPlan> {
  const key = `${schema.id}:${schema.sha256}`;
  let p = plans.get(key);
  if (!p) {
    const files = JSON.parse(schema.files) as { id: string; name: string; url?: string; content: string }[];
    p = buildWsdlImport(files, files[0]?.id, { name: schema.name, sourceUrl: schema.sourceUrl ?? undefined });
    p.catch(() => plans.delete(key));
    plans.set(key, p);
    while (plans.size > MAX_PLANS) plans.delete(plans.keys().next().value as string);
  }
  return p;
}

/** The stored set; one without format 2 is rebuilt from the stored files and saved (it stays as it was if that fails). */
export async function upgradedSchema(schema: IApiSchemaRecord): Promise<IApiSchemaRecord> {
  let set: ValidationSet;
  try { set = JSON.parse(schema.validation); } catch { return schema; }
  if ((set.format ?? 1) >= VALIDATION_FORMAT) return schema;
  try {
    const plan = await planFor(schema);
    await ApiSchemaRepository.updateValidation(schema.id, plan.validationJson, plan.sha256);
    return { ...schema, validation: plan.validationJson, sha256: plan.sha256 };
  } catch {
    return schema;
  }
}

/** An operation by its key; an old `port#operation` key (before 1.10.20) also finds `service/port#operation`. */
export function findOperation(set: ValidationSet, key: string): [string, OperationMeta] | null {
  if (set.operations[key]) return [key, set.operations[key]];
  const hits = Object.entries(set.operations).filter(([k]) => k.endsWith(`/${key}`));
  return hits.length === 1 ? hits[0] : null; // two services can share a port name: only a unique match
}
