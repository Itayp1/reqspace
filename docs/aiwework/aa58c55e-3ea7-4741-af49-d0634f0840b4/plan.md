# תוכנית: /mcp, skill, הוראת חיבור, בדיקות ותיעוד

סדר המשימות הוא סדר הביצוע. בדיקות Playwright רק ב-`tests/e2e/auth/auth-api-security.spec.ts` (ובלשונית: `tests/e2e/ui/global-settings.spec.ts`), בלי קבצי בדיקה חדשים. לא עושים commit ל-`node_modules` או ל-symlink שלהן.

## 1. תלות SDK
- מטרה: להוסיף `@modelcontextprotocol/sdk@1.32.2` (MIT, Node>=18).
- קבצים: `server/package.json`, קובץ ה-lock של השרת.
- בדיקה: `tsc` של השרת עובר ו-`McpServer` ו-`StreamableHTTPServerTransport` מתקמפלים.
- תלות: אין.

## 2. מיפוי כלים מול ה-routes
- מטרה: טבלה (בראש `server/src/mcp/tools/index.ts`) של כל כלי: שם, מתודה, נתיב, תפקיד מינימלי, מקור ב-route. מקורות: `routes/workspaces.ts`, `collections.ts`, `environments.ts`, `userProfileVariables.ts`, `history.ts`, `importExport.ts`, `share.ts`. לבדוק מול ה-UI (client API layer) שאין פעולה ברשימת הבעלים שחסרה, ולרשום ב-`design.md` מה נשאר בחוץ ולמה (חברים, forks, comments וכו').
- קבצים: `server/src/mcp/tools/index.ts` (חדש), עדכון `design.md` אם נמצאה פעולה חסרה.
- בדיקה: Grep על כל `router.(get|post|put|delete)` בקבצים אלה: כל אחד מופיע בטבלה או ברשימת "בחוץ" עם סיבה; אין `/api/auth` או `/api/admin`.
- תלות: אין.

## 3. ספייק: הזרקת בקשה פנימית ל-Express
- מטרה: להכריע בין `light-my-request` (בדיקת רישיון ותלות) להזרקה ידנית לבין loopback HTTP, ולכתוב `callApi({method, path, query, body, authorization, ip})` שמחזיר `{status, json}`. לוודא ש-`req.ip` נשמר (limiters), ש-`authenticate`/`requireWorkspaceRole` עובדים, ושבקשה פנימית ל-`/api/auth/access-tokens` מקבלת 403.
- קבצים: `server/src/mcp/callApi.ts` (חדש), `server/package.json` אם נוספה תלות, `server/src/index.ts` (חשיפת ה-`app` ל-handler אם צריך).
- בדיקה: `tsc` עובר, והספייק מתועד ב-`design.md` (החלטה 3: מה נבחר ולמה). ההוכחה ההתנהגותית (משתמש שני לא רואה workspace של הראשון, 403 על `/api/auth/access-tokens`, `req.ip` נשמר) נעשית ב-Playwright במשימה 6, שתלויה בשלד של משימה 5.
- תלות: 1, 2.

## 4. חילוץ בדיקת Origin וה-helper לשער
- מטרה: `rejectForeignOrigin` ל-`middleware/originCheck.ts` בלי שינוי התנהגות ב-`/api`.
- קבצים: `server/src/middleware/originCheck.ts` (חדש), `server/src/index.ts`.
- בדיקה: בדיקות ה-Origin הקיימות ב-`auth-api-security.spec.ts` עוברות כמו קודם.
- תלות: אין.

## 5. שלד /mcp
- מטרה: handler stateless, GET/DELETE 405, חיווט ב-`index.ts` לפי הסדר בעיצוב (שער DB, Origin, `rateLimit` נפרד, `authenticate`, שער token-only, offline 403), רישום הכלים מהטבלה, שגיאות כלי כ-`isError` עם גוף ה-route. בלי לוג כותרות/גוף.
- קבצים: `server/src/mcp/server.ts`, `server/src/mcp/handler.ts` (חדשים), `server/src/index.ts`.
- בדיקה: Playwright: `initialize` ו-`tools/list` עם טוקן תקף (200 ורשימת כלים); בלי טוקן 401; cookie בלבד 401; טוקן פג 401 `TOKEN_EXPIRED`; מבוטל 401 `TOKEN_REVOKED`; Origin זר 403.
- תלות: 1, 4.

## 6. כלי ה-CRUD
- מטרה: לממש את הטבלה ממשימה 2 מעל `callApi`, עם סכמות zod לקלט שמשקפות את סכמות ה-routes (שימוש חוזר ב-`server/src/schemas/` ככל האפשר, לא סכמה חדשה מקבילה).
- קבצים: `server/src/mcp/tools/*.ts`.
- בדיקה: Playwright: יצירה, קריאה, עריכה ומחיקה של collection/folder/request/environment; כתיבה כ-viewer מחזירה את אותה שגיאת 403 כמו ה-REST; viewer רואה environment עם ערך סוד ריק (masking); חבר שהוסר מאבד גישה בקריאה הבאה; profile variables של משתמש אחד לא נראים לשני.
- תלות: 3, 5.

## 7. import/export ו-share
- מטרה: כלים ל-export של collection, import (collection, curl, raw-http, wsdl) ו-share (יצירה, רשימת קישורים, ביטול) מעל `callApi`. ל-wsdl, שמשתמש ב-fetch חיצוני בשרת (`routes/importExport.ts`), לא מוסיפים הגנה חדשה: ה-route קובע.
- קבצים: `server/src/mcp/tools/importExport.ts`, `server/src/mcp/tools/share.ts`.
- בדיקה: Playwright: export ואז import מחזיר collection זהה בשם ובמספר הבקשות; share מחזיר קישור וביטול מחזיר 404 בקריאה ציבורית; viewer נדחה ביצירת share/ייבוא.
- תלות: 6.

## 8. prepare_request
- מטרה: פורט של בניית הבקשה מהלקוח: `resolveAllVariables` (קדימות global<env<collection<profile, `{{$dynamic}}`, `:pathVar`), params ל-URL, איחוד headers כפולים, ירושת auth folder->collection, `applyRequestAuth`, גוף raw (כולל הסרת הערות JSON ו-Content-Type) / urlencoded / graphql / form-data (קבצים מדולגים עם אזהרה). הנתונים נטענים דרך `callApi` כדי לקבל אותו masking. מחזיר `{method,url,headers,body,bodyKind,warnings,unexecutedScripts}`. לא מריץ סקריפטים ולא שולח בקשה.
- קבצים: `server/src/mcp/prepareRequest.ts`, `server/src/mcp/dynamicVars.ts` (פורט של `client/src/utils/dynamicVars.ts`), `server/src/mcp/tools/prepareRequest.ts`.
- בדיקה: Playwright: בקשה עם משתנה ב-URL/header/body, ב-global וב-environment וב-profile (קדימות נכונה), auth ירושה מ-collection דרך folder, מצב urlencoded ו-graphql, משתנה חסר ב-`warnings`, בקשה עם pre-request script מחזירה `unexecutedScripts`; הציפיות נגזרות מ-`client/src/utils/variables.test.ts` ו-`requestAuth.test.ts`. משתמש זר נדחה.
- תלות: 6.

## 9. save_history
- מטרה: כלי מעל `POST /api/workspaces/:id/history` (ו-`GET`/`DELETE`/`save` הקיימים) לשמירת תוצאת שליחה ע"י הסוכן.
- קבצים: `server/src/mcp/tools/history.ts`.
- בדיקה: Playwright: `prepare_request`, שליחה מקומית של הסוכן מתוך הבדיקה לשרת קטן שמרימה הבדיקה, `save_history`, ואז `list_history` מחזיר את הרשומה; viewer יכול לשמור, משתמש זר לא.
- תלות: 8.

## 10. rate limit והוכחת אי-דליפת הטוקן
- מטרה: לכסות 429 ולהוכיח שהטוקן לא בפלט השרת. לבדוק קודם איך ה-fixtures חושפים את פלט השרת; אם לא, לא ממציאים מנגנון: לתעד ולהשאיר לבדיקה ידנית (משימה 8 המקורית).
- קבצים: `tests/e2e/auth/auth-api-security.spec.ts` (ו-fixtures קיימים אם נדרש).
- בדיקה: הורדת `rateLimit.readMax` בהגדרות והרבה קריאות ל-`/mcp` מחזירות 429 עם `Retry-After`; כמה סוכנים/משתמשים לא חולקים bucket (משתמש ב' לא נחסם בגלל A); חיפוש ערך הטוקן בפלט השרת לא מוצא דבר, כולל בקריאות שנכשלו.
- תלות: 5, 6.

## 11. בלוק חיבור בלשונית "טוקני גישה"
- מטרה: `<origin>/mcp` ודוגמת הגדרה עם `${REQSPACE_TOKEN}` והעתקה; בלי טוקן; RTL עם `dir=ltr` לקוד.
- קבצים: קומפוננטת הלשונית תחת `client/src/components/common/` (שם הקובץ נקבע בקריאת התיקייה), `tests/e2e/ui/global-settings.spec.ts`.
- בדיקה: Playwright: הלשונית מציגה את כתובת `/mcp` של ה-origin ודוגמה בלי `rsp_`; אחרי יצירת טוקן הערך לא מופיע בבלוק.
- תלות: 5.

## 12. skill
- מטרה: `SKILL.md` לפי העיצוב (חיבור, env var, זרימת prepare_request -> שליחה -> save_history, סקריפטים שלא רצים, כל קודי השגיאה כולל `TOKEN_INVALID` ו-429).
- קבצים: `.claude/skills/reqspace-agent/SKILL.md` (חדש).
- בדיקה: Grep מוצא את `TOKEN_EXPIRED`, `TOKEN_REVOKED`, `PASSWORD_CHANGE_REQUIRED`, `TOKEN_SUPERADMIN_FORBIDDEN`, `prepare_request`, `save_history`, `REQSPACE_TOKEN`; ה-frontmatter זהה במבנה ל-skills בתיקייה ו-`name` שווה לשם התיקייה.
- תלות: 8, 9.

## 13. תיעוד
- מטרה: סעיף `/mcp` ב-`README.md` וב-`docs/ARCHITECTURE.md` (בהמשך לסעיף 8 על טוקני גישה): אימות token-only, stateless, Origin, rate limit, כלים עוברים דרך ה-API הקיים, `prepare_request` כפורט של לוגיקת הלקוח (נקודת סטייה), אין מריץ בשרת, offline 403.
- קבצים: `README.md`, `docs/ARCHITECTURE.md`.
- בדיקה: Grep על `/mcp` ו-`prepare_request` בשני הקבצים.
- תלות: 9.

## 14. אימות
- מטרה: הרצת כל הבלוקים, `tsc` לשרת וללקוח, ו-`git status` שמוודא שאין `node_modules` או symlink שלהן.
- בדיקה: הספקים עוברים; `git status` נקי מ-`node_modules`.
- תלות: 1-13.
