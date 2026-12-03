# עיצוב: תיקון כותרת וטקסט Export Data

## מטרה
הטקסט ב-`client/src/pages/AdminPage.tsx:838-840` מבטיח "full JSON dump" הכולל globals והגדרות מערכת. הנתיב `GET /export/:workspaceId` מחזיר רק `{ workspace, collections, folders, requests, environments }` (`server/src/routes/admin.ts:453-477`). המטרה: הטקסט יתאר את מה שהכפתור מייצא באמת, ויפנה ל-Full System Backup (`AdminPage.tsx:834`) לייצוא מלא.

## החלטות
- משנים רק טקסט בלקוח: כותרת ה-Section (שורה 838) והפסקה (שורה 840). אין שינוי בשרת, בלוגיקה או בסינון חברות.
- הניסוח מוגבל למה שהקוד מחזיר: ה-workspace הפעיל בלבד, ורשימה של workspace, collections, folders, requests, environments.
- לא מזכירים globals והגדרות מערכת כמכוסים. הם כן מוזכרים כמה שנמצא ב-Full System Backup: **לא אומרים זאת במפורש** כי לא אומת בקוד של הגיבוי. רק מפנים לגיבוי "לייצוא מלא של המערכת".
- משפט הייבוא נשמר, אבל "the exact state" מוחלף ב"the workspace data", כי "exact state" שגוי בהיקף (הייצוא חלקי).
- טענה נוספת נכונה שאפשר לכלול: סודות בסביבות מרוקנים כברירת מחדל (`admin.ts:462-475`). לא נכללת, כדי לא להרחיב היקף.
- אותו משפט שגוי מחוץ ל-AdminPage: חיפוש `Export Data` / `full JSON dump` / `Export / Import System Data` ב-ts,tsx,md לא מצא טקסט תיאורי נוסף. ההתאמות האחרות הן בדיקות ותוכנית (`tests/e2e/admin/admin-data-import-export.spec.ts:59`, `docs/plans/consolidation-...md`) ולא כוללות את הטענה השגויה. טקסט הכפתור "Export Data" נשאר, כי בדיקות תלויות ב-`data-testid`.
- אישור הייבוא (שורה 870) מזכיר "globals". לא נבדק אם הייבוא מטפל ב-globals; מחוץ להיקף ומסומן כפתוח.

## מה בחוץ
- בדיקת קיום workspace ב-`/export/:workspaceId` והודעת שגיאה בלקוח.
- בדיקת חברות בנתיב הייצוא (מוגן ל-super-admin, `admin.ts:25`).
- כל שינוי ב-Full System Backup, בסינון לפי חברות (תוקן ב-ddd2924) או בטקסט אישור הייבוא.
- פתרון הדיווח המקורי "לא יצא לכל ה-workspaces" על מחשב אחר: תלוי בגרסה אצל האדם.
