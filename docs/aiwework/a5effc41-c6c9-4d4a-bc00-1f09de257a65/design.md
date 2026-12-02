# עיצוב: הבהרת הנוסח בסעיף ייצוא/ייבוא ב-Admin

## מטרה
הכותרת, הטקסט וה-confirm בסעיף "Export / Import System Data" (client/src/pages/AdminPage.tsx:838-842, 870) מבטיחים יותר ממה שהכפתורים עושים: "full JSON dump", "globals", "system configuration", "exact state", ייבוא ל-instance אחר. בפועל הכפתורים עובדים על ה-workspace הפעיל בלבד (AdminPage.tsx:847-849, 863-873). מתקנים רק נוסח, כדי שמי שרוצה להעביר הכול יפנה לגיבוי המלא.

## החלטות
- לא משנים התנהגות ייצוא, ייבוא או סינון. לא נשאלה שאלה: הכול ברור מהקוד.
- נוסח שהוצע לאחר אימות מול הקוד:
  - כותרת: `Export / Import Active Workspace`.
  - טקסט: "These buttons work on the active workspace only. The file contains its collections, folders, requests and environments; values of secret variables are emptied. Import adds the file's content to the active workspace; if it already has data you choose whether to add to it or replace it. To move all workspaces, users and settings, use Full System Backup above."
  - confirm: `This will insert all dumped collections, folders, requests and environments into the active workspace. Proceed?`
- ראיות לפרטי הנוסח:
  - תוכן הקובץ: collections, folders, requests, environments, וגם אובייקט workspace (admin.ts:456-460, 477). בייבוא האובייקט workspace לא משמש (admin.ts:510-559), לכן לא מוזכר.
  - אין globals בייצוא (admin.ts:477) ולכן יוסרו.
  - סודות מרוקנים כברירת מחדל (admin.ts:464-475); הלקוח לא שולח includeSecrets (AdminPage.tsx:849).
  - הייבוא נכנס ל-workspace הפעיל (admin.ts:514, 556; AdminPage.tsx:873).
  - **תיקון להצעה**: "הייבוא מוסיף" לא מדויק. אם ה-workspace לא ריק, השרת מחזיר 409 והלקוח שואל add או replace (admin.ts:495-502; AdminPage.tsx:875-881). לכן הטקסט אומר שבוחרים.
  - **תיקון להצעה**: ה-confirm מזכיר גם folders ו-requests כי הם נכנסים (admin.ts:519-551).
  - גיבוי מלא: users, workspaces, config (systemTransfer.ts:24, 97-99) והוא בסעיף שמעל (AdminPage.tsx:834-836), ולכן "above".
  - e2e בודק `This will insert all dumped` (admin-data-import-export.spec.ts:82) ו-`already has` ב-confirm השני (שורה 90); שניהם נשמרים.
- טבלת פרטי הדיווח:

| פרט | מצב |
|---|---|
| "רק workspaces שהייתי חבר בהם" | פתוח: ייצוא ה-workspace הפעיל לא מסנן לפי חברות (admin.ts:453-455); ייתכן שהאדם ראה workspace פעיל אחד. השינוי רק מבהיר שזה הפעיל |
| "עשיתי כאדם admin" | פתוח: לא נבדק איזה תפקיד; הנתיב דורש super admin (admin.ts:25) |
| איזה כפתור, איזו גרסה, ייבוא במחשב השני | פתוח, לא נבדק |
| הנוסח הישן הבטיח dump מלא | מוסבר: AdminPage.tsx:840-841. השינוי פותר את ההטעיה, לא את מה שהאדם קיבל |

## מה בחוץ
- שינוי התנהגות ייצוא/ייבוא/סינון.
- `aria-label` ל-input בשורה 856 (opacity-0, ללא תווית), שינוי שם "(imported)" ב-systemTransfer.ts:173, הרשאות לפי שייכות (admin.ts:25, 453-455). ממצאים נפרדים, לא קשורים.
