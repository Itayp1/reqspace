# design.md

## מטרה

סעיף "Export / Import System Data" ב-`client/src/pages/AdminPage.tsx:838-899` מבטיח "full JSON dump of the current workspace, environments, collections, globals, and system configuration" (שורה 840). בפועל `GET /admin/export/:workspaceId` מחזיר רק `{ workspace, collections, folders, requests, environments }` של workspace אחד (`server/src/routes/admin.ts:477`), והייבוא מכניס רק collections, folders, requests ו-environments (`admin.ts:510-559`). מתקנים את הטקסט בלבד, כדי שיהיה ברור שהסעיף חל על ה-workspace הפעיל, ומפנים ל-Full System Backup (שורה 834) לייצוא כל ה-workspaces. אין שינוי בהתנהגות.

## החלטות

- **הנחת היסוד מתקיימת** (premise: holds): הטקסט בשורה 840 מבטיח globals ו-system configuration, והשרת לא מחזיר אותם (`admin.ts:477`).
- **כותרת:** "Export / Import Workspace Data" (במקום "System Data").
- **פסקת הסבר (שורה 840-841):** אומרת שהייצוא הוא של ה-workspace הפעיל בלבד, ומפרטת: collections, folders, requests ו-environments. הטענות והראיות:
  - הפעולה חלה על `activeWorkspace` בלבד: `AdminPage.tsx:847,849` ← `admin.ts:453-460`.
  - ערכי משתנים סודיים מיוצאים ריקים כברירת מחדל: `admin.ts:462-475` (נכון לכפתור הזה, שלא שולח `includeSecrets`: `AdminPage.tsx:849`). אפשר לכתוב "secret variable values are left blank".
  - אין globals ואין הגדרות מערכת: `admin.ts:477`.
  - לייצוא כל ה-workspaces, כולל הגדרות המערכת: Full System Backup. ראיה: `systemTransfer.ts:88-90` (כל הטבלאות, כולל `workspaces`, ללא סינון חברות) ו-`systemTransfer.ts:97-99` (config). אומרים "all workspaces" ו"system configuration" רק על הגיבוי המלא.
- **כפתור הייצוא:** `Export "<שם ה-workspace>"`. שם נלקח מ-`activeWorkspace.name` (`authStore.ts:15-17`). `AdminPage.tsx:34` כבר קורא ל-`useAuthStore()`, אז מוסיפים `activeWorkspace` לשם. אם אין workspace פעיל, הטקסט נשאר "Export Data" והכפתור ממשיך להציג את הטוסט הקיים (שורה 848). ה-`data-testid` לא משתנה (`tests/e2e/admin/admin-data-import-export.spec.ts:61`).
- **ייבוא:** משפט בפסקה: "Import adds the file's collections, folders, requests and environments to the active workspace" (`admin.ts:510-559`; בכל ייבוא נוצרים מזהים חדשים, ולכן "adds"; אם ה-workspace לא ריק מוצגת בחירה בין append ל-overwrite: `AdminPage.tsx:875-881`, `admin.ts:495-502`). תיקון נוסף: הודעת האישור בשורה 870 אומרת "collections, environments, and globals", ו-globals לא מיובאים (`admin.ts:510-559`). מתקנים ל-"collections, folders, requests and environments" ומציינים את שם ה-workspace.
- **בדיקה אוטומטית:** מוסיפים לבדיקה הקיימת `server/src/tests/systemTransfer.test.ts` בדיקה על `buildDump`: ה-workspace שהאדמין אינו חבר בו (`ids.ws`, בבעלות bob, `systemTransfer.test.ts:25`) נכלל, ו-`meta.counts.workspaces` שווה ל-`tables.workspaces.length`. זו בדיקה על הלוגיקה שה-endpoint קורא לה (`admin.ts:425`), לא על ה-HTTP route עצמו. בדיקת route מלאה דורשת הקמת שרת עם אימות, וזה לא נעשה בסבב הזה.
- **אין תיקון של "גרסה ישנה":** לפי הישיבה, לפני ddd2924 (1.6.5) רשימת ה-workspaces סוננה לפי חברות גם ל-super-admin (`WorkspaceRepository.ts:48-56`). הסעיף הזה לא נבדק מחדש כאן ולא נוגע בקוד. הגרסה שרצה במחשב האחר לא ידועה.

## מה בחוץ

- שינוי התנהגות הייצוא או הייבוא (כולל הוספת globals או config ל-workspace export).
- בדיקת HTTP מלאה ל-`/admin/system/export`.
- בירור איזה כפתור לחץ האדם ואיזו גרסה רצה אצלו.
- שינוי הגיבוי המלא (`SystemBackupPanel`).
