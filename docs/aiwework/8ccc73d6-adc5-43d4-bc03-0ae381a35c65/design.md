# עיצוב: תיקון הטקסטים של "Export / Import System Data"

## מטרה
הסקשן "Export / Import System Data" (`client/src/pages/AdminPage.tsx:838`) מתאר את "Export Data" כייצוא של מערכת שלמה, אבל הכפתור מייצא workspace פעיל אחד. מתקנים את הטקסטים כדי שיתאימו לקוד, ומפנים ל-"Full System Backup" (`AdminPage.tsx:834`) לייצוא כל המערכת.

## ממצאים מהקוד (כל טענה עם ראיה)
- הכפתור קורא ל-`/api/admin/export/${activeWorkspace._id}` (`AdminPage.tsx:847-849`). ה-endpoint מחזיר `{ workspace, collections, folders, requests, environments }` של workspace אחד (`server/src/routes/admin.ts:453-460, 477`).
- הטקסט הנוכחי (`AdminPage.tsx:840`) אומר "full JSON dump of the current workspace, environments, collections, globals, and system configuration". שני פרטים בו שגויים: אין globals ואין system configuration ב-dump (`admin.ts:477`).
- משתני secret מיוצאים ריקים, כי הלקוח לא שולח `includeSecrets=true` (`admin.ts:464-475`, `AdminPage.tsx:849`).
- הטקסט "import the exact state into another Reqspace instance" (`AdminPage.tsx:841`) לא מדויק. היבוא מקצה מזהים חדשים (`admin.ts:512, 521, 541, 555`), לא מייבא את רשומת ה-workspace מהקובץ, ומכניס הכול ל-workspace הנוכחי (`admin.ts:514`). הסודות ריקים לפי הסעיף הקודם.
- ה-confirm של היבוא (`AdminPage.tsx:870`) אומר "collections, environments, and globals". היבוא מטפל רק ב-collections, folders, requests ו-environments (`admin.ts:510-559`). "globals" שגוי.
- כשה-workspace אינו ריק, היבוא שואל append או overwrite (`admin.ts:495-502`, `AdminPage.tsx:875-881`). overwrite מוחק את ה-collections וה-environments הקיימים (`admin.ts:567-571`).
- ייצוא כל המערכת הוא endpoint אחר ללא סינון חברות: `buildDump` (`admin.ts:425`). זה מתאים להרצה של qa-1 (2 מתוך 4).

## החלטות
- שם הסקשן: "Export / Import Workspace Data". המילה "System" יוצאת.
- שם הכפתור: "Export Active Workspace". נשאר ה-`data-testid` (`export-data-btn`), ולכן בדיקות ה-e2e לא נשברות.
- פסקת ההסבר: מציינת שהייצוא הוא של ה-workspace הפעיל בלבד (collections, folders, requests, environments), ושמשתני secret יוצאים ריקים. כוללת הפניה ל-"Full System Backup" לייצוא כל המערכת. אין בה globals ואין system configuration.
- טקסט היבוא: ה-confirm הופך ל-"This will insert all dumped collections and environments into the current workspace. Proceed?". הקידומת "This will insert all dumped" נשארת, כי `tests/e2e/admin/admin-data-import-export.spec.ts:82` בודק אותה.
- שם כפתור היבוא נשאר "Import Data". הוא כבר חד-משמעי בגלל הסקשן, וה-e2e מזהה אותו לפי testid.
- בדיקה אוטומטית: בדיקת `buildDump` עם שני משתמשים וארבעה workspaces, ובדיקה שה-endpoint הישן מחזיר workspace אחד. לא נוגעים בקוד של `buildDump` או של ה-endpoint.

## מה בחוץ
- שינוי ב-endpoint, ב-`buildDump` או בהתנהגות היבוא.
- ייצוא לפי חברות ("רק workspaces שהייתי חבר בהם"): לא נמצא בשום גרסה, נשאר פתוח.
- בדיקת תפקיד admin לגופו.
- קוד הייצוא של collection, environment ו-profile variables.
- הוספת `includeSecrets` לכפתור.
