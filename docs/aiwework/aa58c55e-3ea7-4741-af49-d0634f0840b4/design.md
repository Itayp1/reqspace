# עיצוב: endpoint /mcp, skill וחיבור סוכן (המשך לטוקני גישה)

## מטרה

סוכן עם טוקן גישה (כבר קיים ב-dev) מתחבר ל-`<URL>/mcp` ויכול לעשות בדיוק מה שה-UI עושה דרך ה-API הקיים, לפי התפקיד החי של יוצר הטוקן. בונים: endpoint MCP בתוך אותו שרת, skill שמסביר חיבור, זרימת שליחת בקשה ושגיאות, בלוק חיבור בלשונית "טוקני גישה", בדיקות ותיעוד. השרת לא שולח בקשות HTTP של משתמש (גם ב-UI): הסוכן שולח בעצמו מהמחשב שלו.

## מה השתנה אחרי תשובת הבעלים

- היה: כלי `run_request` בשרת + 6 כלי קריאה. עכשיו: **אין מריץ בשרת**. במקומו `prepare_request` (מחזיר בקשה מוכנה לשליחה) ושמירת התוצאה ב-history הקיים.
- היה: "כלים דקים מעל השירותים". בפועל כמעט כל הלוגיקה (הרשאות, masking של סודות, audit, socket emit, ולידציה) יושבת ב-handlers של ה-routes ולא בשירותים (`routes/environments.ts:28-46,88-99`, `routes/history.ts:19-50`, `routes/userProfileVariables.ts:37-61`). לכן הכלים לא מועתקים מה-routes אלא **עוברים דרכם**: ראו החלטה 3.
- היה: קריאה + כתיבת בקשות בלבד לפי "למשל". עכשיו: כל היכולות שה-UI מפעיל ברשימת הבעלים (workspaces, collections, folders, requests CRUD, environments ומשתנים, profile variables, history, import/export, share).
- נמחקו: `run_request`, SSRF/undici/timeout/תקרת תשובה בשרת (לא נבנה). הכרעה שנסתמה: ההנחה הקודמת בעיצוב.

## ממצאים מהקוד

- `authenticate`: Bearer מסמן `req.authVia='token'`, דוחה super admin ו-`mustChangePassword` (`middleware/auth.ts:160-174`); ב-offline mode הוא מחבר את המשתמש המקומי (super admin) לפני בדיקת Bearer (`auth.ts:147-156`).
- בדיקת Origin: closure אנונימי ב-`index.ts:257-266`, ל-`/api` בלבד ולא-GET. שערי `/api` האחרים (`secretsGate`, שער `dbStatus`, limiters; `index.ts:246,342-370`) לא חלים על `/mcp`.
- `requireWorkspaceRole` הוא middleware (`rbac.ts:44-78`) ומשחרר super admin; ה-`mutationLimiter` ממפתח לפי `req.ip` (`rateLimit.ts:47`).
- ניהול טוקנים (`/api/auth/access-tokens`) כבר מסרב לבקשת Bearer (403), ולכן טוקן לא יכול ליצור/לבטל טוקנים גם דרך MCP.
- Masking: `maskSecretVariables` מרוקן ערכי סוד למשתמש viewer (`routes/environments.ts:28-46`); העברה דרך ה-route נותנת זאת בלי קוד נוסף.
- בניית הבקשה לשליחה נעשית **רק בלקוח**: `UrlBar.tsx:316-440` (פתרון משתנים, params, headers כפולים, cookies, auth, גוף raw/urlencoded/graphql/form-data, סקריפטים), `utils/variables.ts:69-140` (`resolveAllVariables`), `utils/requestAuth.ts:27-97` (ירושת auth: folder ואז collection), `utils/dynamicVars`. אין קוד משותף client/server (אין תיקיית shared). לכן `prepare_request` הוא **פורט** של הלוגיקה הזו לשרת, עם סיכון סטייה.
- סדר קדימות משתנים בלקוח: global < environment < collection < profile (`variables.ts:76-105`); ערך סביבה = `currentValue || initialValue`; ערך profile = `value` (או `currentValue`).
- סקריפטי pre-request/test רצים בדפדפן ב-worker (`UrlBar.tsx:316`, `new Function`), והם משנים את הבקשה (`mods`). הרצת סקריפט משתמש בשרת אינה אפשרות (אבטחה), ולכן `prepare_request` לא מריץ סקריפטים ומסמן זאת בתוצאה.
- קבצים ב-form-data נשמרים רק כשם (`UrlBar.tsx:399-403`); `prepare_request` מדלג עליהם עם אזהרה, כמו ה-UI.
- `supertest` רק ב-devDependencies; `undici`, `ioredis` ו-`zod` כבר בתלויות. `@modelcontextprotocol/sdk@1.32.2` (MIT) אושר בבדיקת אדם וטרם נוסף ל-`package.json`.

## החלטות

1. **Stateless Streamable HTTP**: `McpServer` ו-transport חדשים לכל POST (`sessionIdGenerator: undefined`, `enableJsonResponse: true`), נסגרים ב-`res.on('close')`; GET/DELETE מחזירים 405.
2. **אימות**: `authenticate` הקיים ואחריו שער `req.authVia==='token'` (אחרת 401; cookie לא מתקבל ב-`/mcp`). ב-offline mode `/mcp` מחזיר 403. סדר ב-`index.ts` (אחרי body parser ו-cookieParser): שער DB, `rejectForeignOrigin` (חילוץ משותף ל-`middleware/originCheck.ts`, `/api` ממשיך כמו היום, `/mcp` על כל המתודות), `rateLimit` נפרד לפי IP לפני `authenticate` (כדי שגם ניחוש טוקנים נספר), `authenticate`, שער token-only, handler.
3. **הכלים עוברים דרך ה-API הקיים, בתוך התהליך**: כל כלי הוא רשומה בטבלה (שם, מתודה, תבנית נתיב, סכמת zod לקלט) שמבצעת בקשה פנימית לאפליקציית Express עם אותו `Authorization`, בלי לעבור רשת. כך `requireWorkspaceRole`, ולידציה, masking, audit וה-sockets נשארים של ה-routes, ואין שכבת הרשאות חדשה. מנגנון ההזרקה (למשל `light-my-request` עם `remoteAddress` של הלקוח המקורי, כדי שה-limiters לא יספרו הכול תחת 127.0.0.1) נקבע בספייק קצר במשימה 3; חלופה מוכרת: loopback HTTP, שחסרונה שכל הסוכנים חולקים bucket אחד של `req.ip`. אם מוסיפים תלות, רישיון נבדק לפני.
4. **רשימת הכלים** (לפי הבעלים; מיפוי מדויק מול ה-routes במשימה 2): workspaces (רשימה/קריאה/יצירה/עדכון/מחיקה), collections, folders, requests (קריאה/יצירה/עריכה/מחיקה/העברה אם ה-UI מבצע), environments + global environment + משתנים, profile variables, history (שמירה/רשימה/מחיקה/שמירה-כבקשה), import/export (collection, curl, raw-http, wsdl), share (יצירה, רשימת קישורים, ביטול). **לא נכללים בסבב**: חברים והזמנות, forks, comments, activity, runner ו-load test (אינם ברשימת הבעלים; ייבדק אם ה-UI מצריך אותם לפני סגירה). `/api/auth/*` ו-`/api/admin/*` לעולם לא ברשימה.
5. **`prepare_request`** (קלט: `requestId`, אופציונלי `environmentId`): טוען בקשה, שרשרת folders וה-collection, ה-environment הנבחר, ה-global וה-profile של המשתמש (דרך אותם endpoints, כלומר עם masking ל-viewer), ומחזיר `{method, url, headers, body, bodyKind, warnings, unexecutedScripts}`: משתנים הוחלפו לפי הקדימות שלמעלה (וגם `{{$dynamic}}` ו-`:pathVar`), params, headers כפולים מאוחדים, ירושת auth, גוף לפי המצב. משתנה חסר נשאר `{{name}}` ונכנס ל-`warnings`. הערכים הסודיים מוחזרים לסוכן במלואם רק אם ה-route מחזיר אותם (editor/owner), בדיוק כמו ל-UI.
6. **שמירת תוצאה**: הכלי `save_history` עוטף `POST /api/workspaces/:id/history` הקיים (viewer ומעלה, כמו ה-UI). הסוכן שולח את הבקשה בעצמו ומעביר את התוצאה.
7. **skill** (`.claude/skills/reqspace-agent/SKILL.md`, frontmatter `name`+`description`): חיבור עם `REQSPACE_TOKEN` ממשתנה סביבה (לא בצ'אט), הזרימה `prepare_request` ← שליחה מהמחשב של הסוכן ← `save_history`, הערה שסקריפטים לא רצים, וטיפול בכל קוד: `TOKEN_EXPIRED`/`TOKEN_REVOKED` (המשתמש יוצר טוקן חדש בלשונית), `PASSWORD_CHANGE_REQUIRED` (המשתמש משנה סיסמה בממשק ואז טוקן חדש), `TOKEN_SUPERADMIN_FORBIDDEN` (חשבון רגיל בלבד), `TOKEN_INVALID`, 429.
8. **UI**: בלשונית "טוקני גישה" בלוק חיבור: `<origin>/mcp` ודוגמת JSON עם `${REQSPACE_TOKEN}`; בלי טוקן.
9. **בלי לוג של טוקן**: ל-`/mcp` לא מוסיפים לוג כותרות/גוף; morgan('dev') ו-`recordError` לא כוללים כותרות (`index.ts:200,308-318`). הבקשה הפנימית לא מדפיסה את `req`.
10. **בדיקות**: רק בספק הקיים `auth-api-security.spec.ts`, בבלוק `MCP endpoint` ליד בלוק הטוקנים. `prepare_request` נבדק מול ציפיות שנגזרות מהבדיקות של הלקוח (`variables.test.ts`, `requestAuth.test.ts`) כדי לחשוף סטייה.

## מה בחוץ

- הרצת בקשות מהשרת, SSRF/undici/timeout לשליחה, הרצת סקריפטים בשרת.
- חברים והזמנות, forks, comments, activity, runner, load test, `/api/admin/*`, `/api/auth/*`.
- sessions/SSE ב-MCP, OAuth של MCP, scope לטוקן.
- קבצי form-data (הקובץ עצמו לא נשמר גם ב-UI).
- אתר ה-docs (`reqspaceDocs`), אימות סוכן אמיתי (בידי אדם), commit של `node_modules` או symlink שלהן.
