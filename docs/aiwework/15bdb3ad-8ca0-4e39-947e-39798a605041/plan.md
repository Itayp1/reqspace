# plan.md

## פרטי הדיווח

| פרט | מצב | ראיה |
|---|---|---|
| לא יוצאו כל ה-workspaces | מוסבר; הטקסט המטעה מתוקן במשימה 1 | `AdminPage.tsx:840,847`, `admin.ts:453-477` |
| רק workspaces שהוא חבר בהם | מוסבר רק אם רצה גרסה לפני ddd2924; הגרסה לא נבדקה | `WorkspaceRepository.ts:48-56` (לפי הישיבה) |
| בתור admin | מוסבר: המסך ל-super-admin בלבד | `App.tsx:92,225`, `admin.ts:25` (לפי הישיבה, לא נקראו שוב כאן) |
| במחשב אחר | פתוח, לא נבדק | אין השפעה של מחשב בקוד |
| איזה כפתור נלחץ | פתוח; אם לחץ על הגיבוי המלא, הטקסט הזה לא רלוונטי וצריך `meta.counts` מהקובץ | לא ניתן לברר מהקוד |

## משימות

### 1. תיקון כותרת וטקסט הייצוא והייבוא
סוג: קוד
- מטרה: הטקסט אומר שהפעולה חלה על ה-workspace הפעיל בלבד, ומפנה ל-Full System Backup.
- קבצים: `client/src/pages/AdminPage.tsx` (שורה 34: להוסיף `activeWorkspace` ל-`useAuthStore()`; שורות 838-842 כותרת ופסקה; 853 תווית הכפתור; 870 הודעת האישור).
- תוכן: ראו design.md. אין להזכיר globals או system configuration כחלק מהייצוא של ה-workspace. לא לשנות `data-testid` ולא לוגיקה.
- בדיקה: `tests/e2e/admin/admin-data-import-export.spec.ts` ממשיך לעבור; בדיקת הטקסט בעין: הכותרת, הפסקה, שם ה-workspace בכפתור והפניה לגיבוי המלא מופיעים.

### 2. בדיקה לייצוא המערכת
סוג: קוד
- תלות: אין (בלתי תלויה במשימה 1).
- מטרה: לוודא ש-`buildDump` כולל workspace שהאדמין אינו חבר בו ושה-`meta.counts` תואם.
- קבצים: `server/src/tests/systemTransfer.test.ts`.
- בדיקה: הבדיקה החדשה עוברת: `tables.workspaces` מכיל את `ids.ws`, ו-`meta.counts.workspaces === tables.workspaces.length`.

### 3. אימות מול האדם
סוג: בדיקת אדם
- מטרה: לברר איזה כפתור נלחץ ואיזו גרסה רצה במחשב האחר.
- בדיקה: האדם מאשר אם השתמש ב"Full System Backup" או ב"Export Data"; אם בגיבוי המלא, מבקשים את `meta.counts` מהקובץ המפוענח או את גרסת השרת.
