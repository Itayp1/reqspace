# תוכנית

## 1. שינוי טקסט הייצוא
סוג: קוד
- מטרה: הניסוח יתאר ייצוא של ה-workspace הפעיל בלבד.
- קובץ: client/src/pages/AdminPage.tsx (שורות 838-854).
- שינויים:
  - כותרת הסקשן (838) ל-"Export current workspace".
  - טקסט הכפתור (853) ל-"Export current workspace".
  - פסקה (840): בלי "full JSON dump" ובלי "system configuration". למשל: "Downloads a JSON export of the current workspace: its environments, collections and globals. To export all workspaces, use the Full System Backup panel above." משפט הייבוא (841) נשאר.
  - בלי שינוי ב-onClick, ב-`data-testid` או בשרת.
- בדיקה: `git diff` מראה שינוי טקסט בלבד בטווח הזה.

## 2. typecheck וטסטים של הקובץ
סוג: קוד
- תלות: משימה 1.
- מטרה: לוודא שלא נשבר דבר.
- הרצה: typecheck של client, וטסטים של AdminPage בלבד. הסוויטה המלאה רצה ב-gate.
- בדיקה: grep על `Export Data` ב-*.ts,*.tsx מחזיר רק הערה ב-tests/e2e/admin/admin-data-import-export.spec.ts:59. הטסט שם משתמש ב-`export-data-btn`, ולכן אין צורך לשנות אותו.

## 3. בדיקה ויזואלית
סוג: בדיקת אדם
- מטרה: לאשר שהמסך ב-Admin קריא ושההפניה ל-"Full System Backup" ברורה.
- בדיקה: פתיחת עמוד Admin, בדיקה שהטקסט החדש מוצג ושהייצוא עדיין מוריד את ה-workspace הפעיל.
