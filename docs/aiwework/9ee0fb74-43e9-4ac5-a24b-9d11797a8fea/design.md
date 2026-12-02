# design — תיקון טקסט Export בלוח Admin

## מטרה
הקטע "Export / Import System Data" ב-`client/src/pages/AdminPage.tsx:838-842` מבטיח ייצוא של "globals, and system configuration" ו"exact state". הכפתור מייצא רק את ה-workspace הפעיל (AdminPage.tsx:847-849), והשרת מחזיר רק `workspace, collections, folders, requests, environments` (admin.ts:477). בנוסף, משתני secret מרוקנים אלא אם נבקש `includeSecrets=true` (admin.ts:464-475), והכפתור לא שולח אותו. לכן "מצב מדויק" שגוי גם מבחינה זו. מתקנים את הטקסט בלבד; ההתנהגות לא משתנה.

## החלטות
- כותרת: "Export / Import Current Workspace".
- טקסט: "Exports the active workspace only: its collections, folders, requests and environments, as a JSON file. Secret variable values are left blank. Globals, system settings and users are not included. To export every workspace, use Full System Backup above."
  - ראיות: workspace-only AdminPage.tsx:847-849; רשימת השדות admin.ts:477; secrets admin.ts:464-475; "above" כי הסקשן ב-834 לפני 838.
- חלק הייבוא, שורה 870: "insert all dumped collections, environments, and globals" — גם הוא שגוי. ב-admin.ts אין התייחסות ל-globals בייבוא (grep על "globals" ב-admin.ts: אין תוצאות). משנים ל-"collections and environments". ההודעות ב-878-879 כבר מדברות רק על collections ו-environments.
- לא נמצאו טקסטים אחרים באותו נושא (grep בתיקיית tests על הניסוחים: אין). בדיקות e2e משתמשות ב-testId, לא בטקסט (admin-data-import-export.spec.ts:59 הערה בלבד).
- כותרת נכונה רק בהיקף: ה-Section מכסה גם ייצוא וגם ייבוא של workspace פעיל (849, 873).

## מה בחוץ
- שינוי התנהגות ייצוא/ייבוא, הוספת globals לייצוא.
- בדיקת הכפתור שהאדם לחץ ובדיקת תקלה אפשרית ב-Full System Backup (נפרד, אם יתברר).
