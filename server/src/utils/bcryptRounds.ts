// Always 12. Only the test runs lower it (BCRYPT_ROUNDS=1; bcryptjs clamps to its minimum of 4) because the pure-JS hash
// blocks the event loop; outside NODE_ENV=test the variable is ignored. It is not a setting and is not documented.
export const BCRYPT_ROUNDS = process.env.NODE_ENV === 'test' ? Number(process.env.BCRYPT_ROUNDS) || 12 : 12;
