# תוכנית

הנחת היסוד (הנוסח הנוכחי מטעה והכפתורים פועלים על ה-workspace הפעיל בלבד): מתקיימת. ראיות ב-design.md (AdminPage.tsx:840-841, 847-849; admin.ts:456-477).

## 1. עדכון כותרת וטקסט
סוג: קוד
- מטרה: לנסח מחדש לפי design.md.
- קובץ: client/src/pages/AdminPage.tsx שורות 838-842 (כותרת `Export / Import Active Workspace` והפסקה).
- בדיקה: הטקסט החדש מופיע, בלי globals, exact state, ייבוא ל-instance אחר.

## 2. עדכון ה-confirm
סוג: קוד (אחרי 1, אותו קובץ)
- מטרה: שורה 870 תהיה `This will insert all dumped collections, folders, requests and environments into the active workspace. Proceed?`
- בדיקה: `tests/e2e/admin/admin-data-import-export.spec.ts` עובר (שורות 82, 90) ו-typecheck של client נקי.

## 3. אימות בדפדפן
סוג: בדיקת אדם
- מטרה: qa-1 בעמוד Admin בודק שהכותרת והטקסט מוצגים ושהם מפנים לגיבוי המלא שמעליהם.
- בדיקה: צילום מסך, וייבוא של קובץ מראה את ה-confirm החדש.

## 4. בירור הדיווח המקורי
סוג: בדיקת אדם
- מטרה: לברר איזה כפתור, איזו גרסה ואיזה תפקיד היו במחשב השני, ואם ה-workspace הפעיל שם היה הצפוי.
- בדיקה: תשובה של האדם; ללא זה "רק אלו שהייתי חבר בהם" נשאר פתוח.
