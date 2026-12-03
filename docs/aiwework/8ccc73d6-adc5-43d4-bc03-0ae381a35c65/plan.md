# תוכנית

הנחת היסוד (הכפתור מייצא workspace אחד ולא את המערכת): **מתקיימת**. ראיה: `server/src/routes/admin.ts:453-460, 477` ו-`client/src/pages/AdminPage.tsx:847-849`.

## טבלת פרטי הדיווח
| פרט | מצב |
|---|---|
| "Export Data" ייצא workspace אחד ולא את כל המערכת | מוסבר (`admin.ts:453-460`). התיקון של הטקסטים פותר את ההטעיה |
| "רק לאחו שהייתי חבר בהם" (ייצוא לפי חברות) | פתוח: אין ייצוא לפי חברות בקוד, והתיקון לא פותר אותו |
| תפקיד admin | לא נבדק לגופו |
| המחשב והגרסה (לפני f789a84) | פתוח. התיקון נכון בכל גרסה כזו |
| "Download encrypted backup" כמקור הדיווח | לפי qa-1 לא מתאים: הוא מייצא את כל המערכת (`admin.ts:425`) |
| טקסט היבוא (globals ו-"exact state") | שגוי לפי `admin.ts:510-559`, ומתוקן במשימה 1 |

## משימות

### 1. תיקון הטקסטים בסקשן
- סוג: קוד
- מטרה: הטקסטים בסקשן יתארו נכון ייצוא של workspace פעיל ויבוא ל-workspace הנוכחי.
- קבצים: `client/src/pages/AdminPage.tsx` (שורות 838-899).
- שינויים:
  - כותרת: "Export / Import Workspace Data".
  - פסקה (840-841): הייצוא הוא של ה-workspace הפעיל בלבד (collections, folders, requests, environments), משתני secret יוצאים ריקים, ולייצוא כל המערכת יש להשתמש ב-"Full System Backup". להסיר "globals", "system configuration" ו-"exact state".
  - כפתור (853): "Export Active Workspace".
  - confirm של היבוא (870): "This will insert all dumped collections and environments into the current workspace. Proceed?".
  - לפני הניסוח לקרוא את `SystemBackupPanel` ולוודא שההפניה מתארת אותו נכון.
- בדיקה: קריאת הקוד אחרי השינוי מראה שאין "globals", "system configuration" או "exact state" בסקשן. `tests/e2e/admin/admin-data-import-export.spec.ts:82` ממשיך לעבור, כי הקידומת "This will insert all dumped" נשארת, וכך גם ה-testid-ים.

### 2. בדיקה אוטומטית לשני הייצואים
- סוג: קוד
- תלות: אין (בלתי תלויה במשימה 1).
- מטרה: להוכיח ש-buildDump כולל workspaces שהמייצא לא חבר בהם, ושה-endpoint הישן מחזיר workspace אחד.
- קבצים: `server/src/tests/systemTransfer.test.ts` (בדיקת `buildDump`; לבדוק איך הקובץ מכין נתונים). בדיקת ה-endpoint אפשר ב-`server/src/tests/fix1.e2e.test.ts` (מדגים קריאה ל-`/api/admin/export/:id`) או בקובץ חדש לידו.
- שלבים:
  - ליצור שני משתמשים וארבעה workspaces. ה-admin חבר ב-2 מהם.
  - `buildDump({ includeHistory: false })` כולל את כל 4 ה-workspaces, כולל אלה שה-admin לא חבר בהם.
  - `GET /api/admin/export/<workspaceId>` מחזיר `workspace` אחד בלבד, ו-collections מאותו workspace בלבד.
- בדיקה: הבדיקות עוברות, ונכשלות אם `buildDump` מסונן לפי חברות.

### 3. בדיקת אדם
- סוג: בדיקת אדם
- מטרה: לוודא במסך האמיתי שהניסוח ברור ולא מטעה.
- בדיקה: להיכנס כ-admin ל-Settings, לקרוא את הסקשן, ללחוץ "Export Active Workspace" ולוודא שמתקבל workspace אחד. לבדוק שההפניה ל-"Full System Backup" מובילה לסקשן שמעליו.
