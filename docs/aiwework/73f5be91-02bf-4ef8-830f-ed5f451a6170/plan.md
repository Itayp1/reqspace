# תוכנית

הנחת יסוד (הטקסט שגוי בהיקפו): מתקיימת. ראיה: `AdminPage.tsx:840` מבטיח globals והגדרות מערכת; `admin.ts:477` מחזיר רק workspace, collections, folders, requests, environments.

## משימות

### 1. תיקון כותרת וטקסט Export Data
סוג: קוד
- מטרה: לתאר ייצוא של ה-workspace הפעיל בלבד ולהפנות ל-Full System Backup.
- קובץ: `client/src/pages/AdminPage.tsx` שורות 838-842.
- שינוי:
  - כותרת: `Export / Import Active Workspace`
  - פסקה: `Export Data downloads a JSON file of the active workspace only: its collections, folders, requests, and environments. For a full export of the whole system, use Full System Backup above. You can use this file to import the workspace data into another Reqspace instance.`
- בדיקה: קריאת הקובץ מראה את הנוסח החדש; `data-testid` ללא שינוי; `grep "globals, and system configuration"` ב-`client/src` ריק; בדיקת e2e `tests/e2e/admin/admin-data-import-export.spec.ts` לא תלויה בכותרת (חיפוש בקובץ אחרי "Export / Import System Data" ריק).
- הערה: "Full System Backup above" נכון כי ה-Section שלו בשורה 834, לפני זה.

### 2. בדיקת אדם: הדיווח המקורי
סוג: בדיקת אדם
- מטרה: לוודא איזו גרסה ואיזה כפתור הופעלו במחשב האחר.
- בדיקה: אם הופעל Full System Backup בגרסה 1.6.5 ומעלה, לבדוק את `meta.counts` בקובץ שהתקבל.

## טבלת פרטי הדיווח

| פרט | מצב |
|---|---|
| לא יוצאו כל ה-workspaces | מוסבר: Export Data מייצא workspace אחד (`admin.ts:453-477`). משימה 1 מתקנת את הטקסט המטעה. |
| רק workspaces שהייתי חבר בהם | פתוח: מוסבר רק אם רצה גרסה לפני ddd2924; Full System Backup נוכחי מייצא הכול (`systemTransfer.ts:88-90`). לא נפתר בשינוי. |
| עשיתי כ-admin | מוסבר (`admin.ts:25`). |
| מחשב אחר | פתוח, ידוע רק לאדם (משימה 2). |
