# תוכנית: טוקן גישה לסוכנים

נחסם עד שמישהו עם רשת מבצע את משימה 1: משימות 2-8 (טוקן, UI) לא תלויות בה. משימות 6-7 (/mcp, skill) תלויות.

## בדיקת הנחת היסוד

- הנחה: `authenticate` מקבל רק cookie ואפשר להוסיף ענף Bearer בו. **מתקיימת** (`server/src/middleware/auth.ts:137,156`).
- פרט שגוי בהצעה שתוקן: "נפסל בשינוי סיסמה" לא מתקבל מ-`tokenVersion` כי logout מעלה אותו גם (`routes/auth.ts:210`). נדרש ביטול מפורש ב-`change-password` (`routes/auth.ts:309-316`), משימה 3.

## טבלת פרטים

| פרט בבקשה | מצב |
|---|---|
| טוקן אטום, hash בלבד, תפוגה, ביטול | נפתר במשימות 2-3 |
| Bearer מול REST הקיים | נפתר במשימה 3 |
| Bearer מול `/mcp` | נפתר במשימה 6 (תלוי במשימה 1) |
| הרשאות חיות של היוצר, בלי scope | נפתר: אותו `req.user` (משימה 3) |
| בלי super admin | נפתר במשימה 3 |
| נפסל בשינוי סיסמה, לא ב-logout | נפתר רק עם ביטול מפורש ב-`change-password` (משימה 3); `tokenVersion` לא מתאים |
| לשונית "טוקני גישה" | נפתר במשימה 5; דורש הוספת מנגנון לשוניות כי אין כאלה היום |
| skill | נפתר במשימה 7, פורמט לא נבדק |
| גרסת SDK, רישיון, Streamable HTTP, פורמט SKILL.md | פתוח (משימה 1) |
| סריקת לוגים חלקית | פתוח: משימה 8 |
| rate limit משותף בין מופעים | פתוח/מחוץ להיקף; עם `REDIS_URL` כבר משותף (`rateLimit.ts:26-29`) |

## משימות

### 1. בדיקת SDK ו-SKILL.md (לפני 6-7)
- סוג: בדיקת אדם
- מטרה: לאשר גרסת `@modelcontextprotocol/sdk`, רישיון, תמיכת Streamable HTTP בשילוב Express, ופורמט SKILL.md הנוכחי.
- קבצים: אין שינוי; תוצאה נרשמת ב-`design.md`.
- הוכחה: גרסה ורישיון רשומים, ודוגמה קטנה של שרת Streamable HTTP שעונה ל-initialize.

### 2. טבלה, מודל ו-repository
- סוג: קוד
- מטרה: טבלה `access_tokens` (id, userId, name, tokenHash unique, expiresAt, revokedAt, revokedReason, lastUsedAt, createdAt).
- קבצים: `server/src/db/migrations/025-access-tokens.ts` (לפי תבנית 023), `server/src/db/sql-models/index.ts`, `server/src/repositories/AccessTokenRepository.ts` חדש, `UserDeletionRepository.ts`/`CascadeRepository.ts` (מחיקת טוקנים עם המשתמש).
- בדיקה: jest ב-`server/src/tests/userDeletion.test.ts` (קיים): מחיקת משתמש מסירה את הטוקנים שלו; בדיקת repository בקובץ ה-repositories הקיים (`db.repositories.test.ts`). לא ליצור קבצי בדיקה חדשים (CLAUDE.md:29).
- תלות: אין.

### 3. ענף Bearer ב-authenticate וביטול בשינוי סיסמה
- סוג: קוד
- מטרה: ב-`authenticate`, אחרי שורה 137 ולפני 156: אם יש `Authorization: Bearer rsp_...`, חשב sha256 ומצא; בדוק קיום, `revokedAt`, `expiresAt`, משתמש פעיל, דחה `isSuperAdmin`, `mustChangePassword`; הצב `req.user`; בלי רענון cookie; `lastUsedAt` עד פעם בדקה. קודי שגיאה: `TOKEN_INVALID`, `TOKEN_EXPIRED`, `TOKEN_REVOKED`, `TOKEN_SUPERADMIN_FORBIDDEN`, `PASSWORD_CHANGE_REQUIRED`. ב-`change-password` (`routes/auth.ts:309-316`) לבטל את כל הטוקנים הפעילים של המשתמש. Logout לא נוגע בטוקנים.
- קבצים: `server/src/middleware/auth.ts`, `server/src/routes/auth.ts`.
- בדיקה: Playwright בספק ה-auth הקיים תחת `tests/e2e/<world>/` (העולם המתאים לפי `docs/plans/e2e-worlds.md`): טוקן תקף עובד מול `/api/auth/me`; פג; מבוטל; אחרי שינוי סיסמה נדחה `TOKEN_REVOKED`; אחרי logout עדיין עובד; משתמש מושעה נדחה; super admin נדחה ב-`/api/admin/*`; אותה בדיקה ל-offline לא נשברת.
- תלות: 2.

### 4. API לניהול טוקנים
- סוג: קוד
- מטרה: `POST/GET/DELETE /api/auth/access-tokens` רק לסשן cookie (בקשת Bearer מקבלת 403). הערך מוחזר פעם אחת ביצירה, תפוגה 7/30/90 בלבד, שם חובה, מגבלת כמות טוקנים פעילים למשתמש. ביטול בבעלות בלבד. סכמת zod בקובץ הסכמות הקיים.
- קבצים: `server/src/routes/auth.ts` (או router קטן ב-`routes/`), `server/src/schemas/`, `server/src/middleware/auth.ts` (סימון `req.authVia='token'`).
- בדיקה: Playwright באותו spec של משימה 3: יצירה, רשימה בלי ערך, ביטול, ניסיון ליצור/לבטל בעזרת טוקן נדחה, ביטול טוקן של משתמש אחר נדחה.
- תלות: 3.

### 5. לשונית "טוקני גישה" ב-GlobalSettingsModal
- סוג: קוד
- מטרה: הוספת לשוניות למודל (היום מסך אחד, `GlobalSettingsModal.tsx:164-270`) ולשונית חדשה לפי החלטה 6 בעיצוב. הטקסט מתאר רק מה שהקוד מקיים (ראו החלטה 6). לא מציגה "הרשאות" כ-chips, כי הן חיות ולא נשמרות בטוקן.
- קבצים: `client/src/components/common/GlobalSettingsModal.tsx`, קומפוננטת לשונית חדשה תחת `client/src/components/common/`, שכבת ה-API של הלקוח הקיימת, `ConfirmModal` הקיים.
- בדיקה: Playwright בספק ה-UI הקיים: יצירה מציגה ערך פעם אחת עם העתקה; סגירה בלחיצה מבחוץ לא עובדת לפני "שמרתי"; ביטול דרך ConfirmModal; מצב ריק ושגיאה; ניווט במקלדת.
- תלות: 4.

### 6. endpoint /mcp
- סוג: קוד
- מטרה: `/mcp` Streamable HTTP מעל `authenticate`, עם חילוץ בדיקת ה-Origin (`index.ts:257-266`) לפונקציה משותפת שמחוברת גם ל-`/mcp`, ועם `rateLimit`. כלים דקים מעל ה-REST הקיים. בלי לוג של כותרות.
- קבצים: `server/src/index.ts`, `server/src/mcp/` חדש, `server/package.json` (תלות לפי תוצאת משימה 1).
- בדיקה: Playwright: initialize עם טוקן תקף; בלי טוקן 401; Origin זר 403; חריגה מ-rate limit 429.
- תלות: 1, 3.

### 7. skill לחיבור סוכן
- סוג: קוד
- מטרה: `.claude/skills/reqspace-agent/SKILL.md`: חיבור ל-`/mcp`, שימוש בטוקן מ-env ולא בצ'אט, ופעולה לכל קוד שגיאה (`TOKEN_EXPIRED` ו-`TOKEN_REVOKED`: בקש מהמשתמש טוקן חדש; `PASSWORD_CHANGE_REQUIRED`: המשתמש משנה סיסמה בממשק).
- קבצים: קובץ חדש בלבד.
- בדיקה: קריאה לפי פורמט שנבדק במשימה 1.
- תלות: 1, 6.

### 8. אימות סופי
- סוג: בדיקת אדם
- מטרה: סריקת לוגים שאינה regex בלבד (הרצה מול שרת עם טוקן ובדיקת הפלט, כולל morgan ו-errorReporter), וחיבור סוכן אמיתי דרך ה-skill.
- בדיקה: הטוקן לא מופיע בפלט השרת; סוכן מתחבר ומבצע קריאה.
- תלות: 6, 7.

### 9. תיעוד
- סוג: קוד
- מטרה: עדכון `README.md` ו-`docs/ARCHITECTURE.md` בנתיב הטוקן; לפי `CLAUDE.md:64-68` גם אתר ה-docs (`reqspaceDocs`, ריפו אחות, בידי האדם).
- קבצים: `README.md`, `docs/ARCHITECTURE.md`.
- בדיקה: Grep על "access token" מוצא את הסעיף.
- תלות: 6.
