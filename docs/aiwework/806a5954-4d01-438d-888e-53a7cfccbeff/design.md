# design.md

## מטרה
לתקן ניסוח מטעה בסעיף "Export / Import System Data" בעמוד האדמין. הסעיף מבטיח "full JSON dump of the current workspace, environments, collections, globals, and system configuration", אבל הכפתור מייצא workspace פעיל אחד בלבד. לוגיקת הייצוא והייבוא לא משתנה.

## החלטות
- לא נוגעים בשרת. הראיות:
  - `admin.ts:453-477`: הייצוא מחזיר workspace, collections, folders, requests ו-environments של workspaceId אחד.
  - `AdminPage.tsx:847-849`: הכפתור שולח את ה-workspace הפעיל בלבד.
  - `admin.ts:464-475`: בלי `includeSecrets` ערכי הסודות מרוקנים, והכפתור לא שולח את הפרמטר.
  - `admin.ts:510-559`: הייבוא מכניס רק collections, folders, requests ו-environments.
- Globals לא נכללים. הם נשמרים בטבלה נפרדת (`workspaces.ts:196`, `SqlGlobalEnvironment`), והייצוא לא קורא להם. הייבוא לא מכניס אותם (`admin.ts:510-559`).
- הכותרת "System Data" מטעה גם לגבי הייבוא (`AdminPage.tsx:863-881`, workspace פעיל אחד), ולכן היא מוחלפת ב-"Export / Import Active Workspace".
- הפסקה (`:839-842`) תכתוב:
  - הפעולה חלה על ה-workspace הפעיל בלבד, ושמו מופיע בטקסט.
  - מה נכלל: collections, folders, requests ו-environments.
  - מה לא נכלל: הגדרות מערכת, globals וערכי סודות (הסודות מרוקנים).
  - הפניה ל-"Full System Backup" לייצוא כל ה-workspaces.
- שם ה-workspace מוצג בכפתור: `Export Data` נשאר בתחילת הטקסט, ואחריו ` — {activeWorkspace.name}`. ה-testids `export-data-btn` ו-`import-data-input` לא משתנים.
- חלון אישור הייבוא (`:870`): מסירים את "globals". הנוסח: `This will insert all dumped collections, folders, requests, and environments into the current workspace. Proceed?` המחרוזת `This will insert all dumped` נשארת (הטסט `admin-data-import-export.spec.ts:82`), וכך גם `already has` ב-`:878` (הטסט `:90`).
- הניסוח לא יכלול "full dump", "system data" או "system configuration".
- הנחה לא מאומתת: המדווח לחץ על "Export Data". אם הוא לחץ על "Full System Backup" וחסרים שם workspaces, זה באג אחר שהתיקון הזה לא פותר. אז צריך לבדוק את `buildDump` ואת TABLES ב-`systemTransfer.ts`.
- לא נבדק: מה ה-endpoint של רשימת ה-workspaces (`App.tsx:156`) מחזיר לאדמין.

## מה בחוץ
- שינויי שרת, ייצוא סודות, וייבוא globals.
- טסט שמוודא ש-Full System Backup כולל workspace שהאדמין לא חבר בו.
- חקירת באג אפשרי ב-Full System Backup.
