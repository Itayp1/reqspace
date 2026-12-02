# עיצוב: ניסוח ייצוא ה-workspace ב-AdminPage

## מטרה
הכותרת "Export / Import System Data" והמילים "full JSON dump" ו-"system configuration" (client/src/pages/AdminPage.tsx:838-840) רומזות שהכפתור מייצא את כל המערכת. בפועל הוא מייצא רק את ה-workspace הפעיל (שורות 847-849). משנים טקסט בלבד כדי שהניסוח יתאים להתנהגות, ומפנים לפאנל "Full System Backup" (שורה 834) לייצוא כל ה-workspaces.

## החלטות
- הנחת היסוד מתקיימת: הכפתור קורא ל-`/api/admin/export/${workspaceId}` של ה-workspace הפעיל (AdminPage.tsx:847-849).
- הכותרת והכפתור יהיו "Export current workspace". הפסקה תיוותר בלי "full JSON dump" ו-"system configuration", ותכלול הפניה ל-"Full System Backup" לייצוא כל ה-workspaces.
- אין שינוי בלוגיקה, ב-`data-testid` או בשרת. הטסט היחיד שנוגע בכפתור משתמש ב-`export-data-btn` (tests/e2e/admin/admin-data-import-export.spec.ts:61). "Export Data" שם הוא הערה בלבד (שורה 59), ואף טסט לא מחפש את הטקסט הישן.
- נקודה לתשומת לב: הסקשן כולל גם ייבוא (שורות 855 ואילך). הכותרת תהיה לפי הבקשה, "Export current workspace". אם הבעלים ירצה שהכותרת תכסה גם ייבוא, זו החלטה נפרדת.

## מה בחוץ
- סיכום ספירות ב-SystemBackupPanel אחרי הורדה.
- איחוד שני הייצואים לממשק אחד.
- שינוי ב-endpoint או בבדיקת חברות ב-workspace (הראוטר מוגן ב-requireSuperAdmin, admin.ts:25).
