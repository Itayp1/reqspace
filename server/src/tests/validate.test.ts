import { validate } from '../middleware/validate';
import { updateSettingsSchema, changePasswordSchema } from '../schemas/auth.schemas';

function run(schema: any, body: unknown) {
  let status = 200;
  let passed = false;
  const req: any = { body };
  const res: any = { status: (s: number) => { status = s; return res; }, json: () => res };
  validate(schema)(req, res, () => { passed = true; });
  return { status, passed, body: req.body };
}

it('keeps unknown keys through a passthrough schema (the route drops them)', () => {
  const r = run(updateSettingsSchema, { timeout: 5, somethingElse: 1 });
  expect(r.passed).toBe(true);
  expect(r.body.somethingElse).toBe(1);
});

it('forces every other object schema to be strict', () => {
  expect(run(changePasswordSchema, { newPassword: 'long-enough-1', extra: 1 }).status).toBe(400);
});
