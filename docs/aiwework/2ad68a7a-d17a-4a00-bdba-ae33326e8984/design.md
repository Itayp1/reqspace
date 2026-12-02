# עיצוב: הבהרת אזור "Export / Import System Data"

## מטרה
האזור הישן ב-`client/src/pages/AdminPage.tsx:838-873` מציג כותרת וטקסט שמבטיחים "full JSON dump of the current workspace, environments, collections, globals, and system configuration" (שורה 840). בפועל ה-handler מחזיר רק `{ workspace, collections, folders, requests, environments }` של workspace אחד (`server/src/routes/admin.ts:477`). בונים תיקון טקסט בלבד, שמבהיר שהאזור פועל על ה-workspace הפעיל, ומפנה ל-"Full System Backup" (שורה 834) לייצוא כל ה-workspaces והגדרות המערכת.

## החלטות
- **הצעה שהוצבעה: תקפה (`holds`)**, אבל נוסח הטקסט הישן לא נשמר: הוא טוען globals ו-system configuration, ואין לכך ראיה (admin.ts:477).
- **כותרת**: "Export / Import System Data" מבטיחה יותר ממה שהפעולה עושה (גם הייבוא הוא ל-workspace הפעיל, admin.ts:486-488,514,556). לכן הכותרת משתנה ל-"Export / Import Active Workspace". הכותרת היא חלק מהתיקון, לא רק הפסקה.
- **פסקה (נוסח מוצע)**: "Export Data downloads a JSON file of the active workspace only: its workspace record, collections, folders, requests and environments. Secret variable values are left blank. To export all workspaces and the system settings, use Full System Backup above. Import adds a file of this kind into the active workspace."
  - ראיות: האובייקט admin.ts:477; ריקון secrets כברירת מחדל admin.ts:464-475 (הכפתור לא שולח `includeSecrets`, AdminPage.tsx:849); ייבוא ל-`workspaceId` של ה-workspace הפעיל AdminPage.tsx:863,873 ו-admin.ts:514,556; "Full System Backup" מופיע ב-AdminPage.tsx:834.
  - לא נכתב: system, full dump, globals, system configuration, או כמה workspaces.
- **הייבוא (855-873) נשאר**. הפסקה החדשה מזכירה אותו כדי שמידע נכון לא ייעלם.
- **תיקון נלווה**: הודעת האישור בשורה 870 מזכירה "globals", אבל השרת מייבא רק collections, folders, requests ו-environments (admin.ts:510-559). מתקנים ל-"collections, environments and requests" (folders נכללים ב-collections).
- **שם ה-workspace ליד הכפתור**: מציגים `activeWorkspace.name` ליד `export-data-btn`. השדה `name` קיים ב-store (דוגמה לשימוש: `WorkspaceSettingsModal.tsx:20`). אם אין workspace פעיל, מציגים טקסט שאין workspace.
- **נדחה**: איחוד לייצוא אחד והסרת הכפתור הישן, כי הייבוא שמתחתיו פועל על workspace פעיל.

### טבלת פרטי הדיווח
| פרט | מצב |
|---|---|
| הכותרת/טקסט מבטיחים יותר מה-workspace הפעיל | השינוי פותר |
| הייצוא הישן נותן workspace אחד | מוסבר (admin.ts:477) |
| "רק workspaces שהוא חבר בהם" | לא נבדק; אף כפתור לא נותן זאת; פתוח |
| איזה כפתור נלחץ, גרסה ו-DB במחשב האחר | פתוח, ידוע רק לאדם |
| חסרים workspaces ב-Download encrypted backup | פתוח; התיקון לא מכסה; לבדוק `.rqsx` meta.counts.workspaces וגרסת שרת/DB |

## מה בחוץ
- שינוי בשרת ובנתיבי הייצוא/ייבוא.
- הסרה או איחוד של הכפתור.
- חקירת גיבוי מלא שחסרים בו workspaces, ובדיקה אוטומטית שהוא מכיל workspaces של אחרים.
- שינוי הרשאות ב-`/admin/export/:workspaceId` (תקין למנהל-על, admin.ts:25).
