# עיצוב: תיקון ניסוח בלוק "Export Data" במסך Admin

## מטרה
הבלוק ב-`client/src/pages/AdminPage.tsx:838-842` נקרא "Export / Import System Data" ומבטיח dump של "the current workspace, environments, collections, globals, and system configuration". בפועל הכפתור קורא ל-`/api/admin/export/${workspaceId}` (AdminPage.tsx:849) והשרת מחזיר רק `{ workspace, collections, folders, requests, environments }` (admin.ts:477), בלי הגדרות מערכת. הניסוח הזה הוביל משתמש להאמין שזה ייצוא של כל המערכת. מתקנים את הכותרת והטקסט כך שיהיה ברור שמדובר ב-workspace פעיל אחד, ושיפנו ל-"Full System Backup" (AdminPage.tsx:834) לייצוא כל המערכת.

## החלטות
- משנים רק טקסט בלקוח; אין שינוי בשרת (החלטת הישיבה).
- פרטים שאומתו מול הקוד, ונכנסים לטקסט:
  - workspace פעיל אחד: AdminPage.tsx:847-849.
  - תוכן: workspace, collections, folders, requests, environments: admin.ts:477.
  - ערכי secret בסביבות מרוקנים כברירת מחדל, והכפתור לא שולח `includeSecrets`: admin.ts:464-475, AdminPage.tsx:849.
  - ללא הגדרות מערכת: אין config ב-dump (admin.ts:477).
  - הייבוא הוא ל-workspace הפעיל, עם בחירת append/overwrite כשהוא לא ריק: AdminPage.tsx:863, 875-881.
- תיקון לטקסט הישן: הוסרו "globals" ו-"system configuration". "globals" לא נכלל במפורש ב-dump: הוא נשלף מ-`SqlEnvironment` לפי workspaceId (admin.ts:460), ו-globals נשמרים בטבלה נפרדת `SqlGlobalEnvironment` (workspaces.ts:196). לכן לא טוענים שהם נכללים.
- כותרת חדשה: `Export / Import Active Workspace`.
- טקסט חדש (פסקה): "Export Data downloads a JSON file of the active workspace only: its collections, folders, requests and environments. Secret variable values are left blank. System settings and other workspaces are not included. To export the whole system, use Full System Backup above. The file can be imported into a workspace in another Reqspace instance with the Import button."
- הניסוח "Import" נשאר בכותרת כי הכפתור הסמוך מייבא (AdminPage.tsx:856-881). ה-`accept=".json"` (שורה 859) מתאים ל-dump.
- ה-Import עצמו לא נבדק מול ה-dump מעבר לשורות שצוטטו, ולכן הטקסט לא מבטיח "exact state" כמו הטקסט הישן.

## מה בחוץ
- שינוי שרת, שינוי ה-picker של ה-workspaces (תוקן כבר ב-1.6.5, ddd2924 לפי הישיבה).
- הצגת ספירות (meta.counts) ב-SystemBackupPanel.tsx:84-98.
- תיקון הטקסט של confirm הייבוא (AdminPage.tsx:870) שמזכיר globals.
- הסבר לדיווח "מחשב אחר": דורש גרסה, כפתור וסוג קובץ מהאדם.
