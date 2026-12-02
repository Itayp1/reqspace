# design – הבהרת טקסט "Export / Import" במסך Admin

## מטרה
האזור "Export / Import System Data" ב-`client/src/pages/AdminPage.tsx:838-842` מייצא ומייבא workspace פעיל אחד, אבל הכותרת והפסקה מבטיחות ייצוא מערכת ו"system configuration". מתקנים רק טקסט, כך שיתאר במדויק מה הכפתורים עושים ויפנה ל-"Full System Backup" (AdminPage.tsx:834) לייצוא כל המערכת.

## החלטות
- הנחת היסוד מתקיימת: הכפתור קורא ל-`/api/admin/export/${workspaceId}` של ה-workspace הפעיל (AdminPage.tsx:847-849), והשרת מחזיר `{ workspace, collections, folders, requests, environments }` בלבד (admin.ts:477). אין בו config.
- פרט נוסף שגוי בפסקה הישנה: "globals". globals הם טבלה נפרדת (`SqlGlobalEnvironment`, workspaces.ts:196) ואינם בקובץ הייצוא (admin.ts:453-477). מוסר מהפסקה.
- אותה טענה שגויה מופיעה בחלון האישור של הייבוא (AdminPage.tsx:870: "collections, environments, and globals"). מתקנים גם אותה, כי היא חלק מאותה פעולה. הייבוא עצמו לא כולל globals (admin.ts:510-559).
- ערכי משתנים סודיים מרוקנים בייצוא הזה כברירת מחדל, והכפתור לא שולח `includeSecrets` (admin.ts:464-475, AdminPage.tsx:849). הפרט הזה היה חסר בטקסט הישן ונכנס, כי הוא נכון וחשוב למי שמעביר קובץ.
- הכותרת הוחלפה, כי "System Data" מבטיחה יותר ממה שנעשה.
- נוסח:
  - כותרת: `Export / Import Current Workspace`
  - פסקה: `Exports the active workspace only (its collections, folders, requests and environments) as a JSON file. Values of secret variables are left blank. Import loads such a file into the active workspace, in this or another Reqspace instance. To export the whole system, including all workspaces, use "Full System Backup" above.`
  - חלון אישור ייבוא (שורה 870): `This will insert all dumped collections and environments into the current workspace. Proceed?`
- ה-"above": הגיבוי המלא נמצא ישירות מעל (שורות 834-836).
- הערה: קוד ה-"as a file in another instance" נשען על ייבוא ל-workspace פעיל (admin.ts:486-488), ולכן הניסוח "loads into the active workspace".

## מה בחוץ
- שינוי בהתנהגות הייצוא, הייבוא או הגיבוי המלא.
- הצגת מספר ה-workspaces ב-SystemBackupPanel.
- בירור גרסה/כפתור אצל האדם ("רק לאלו שהייתי חבר בהם") ו"Check file" המושבת: נשארו פתוחים.
- הגנת חברות ב-`GET /export/:workspaceId` (מוגן ב-requireSuperAdmin, מידע בלבד).
- בדיקות e2e קיימות לא מצביעות על הכותרת (grep ב-tests: אין התאמה).
