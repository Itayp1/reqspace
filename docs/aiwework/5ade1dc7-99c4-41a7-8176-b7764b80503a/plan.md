# תוכנית

הנחת היסוד (הכפתור מייצא workspace פעיל אחד והטקסט מבטיח יותר): מתקיימת. ראיות: `AdminPage.tsx:840,847-849`, `admin.ts:477`.

## טבלת פרטי הדיווח
| פרט | מצב | מה השינוי עושה |
|---|---|---|
| export לא כלל את כל ה-workspaces | מוסבר: workspace פעיל בלבד (`AdminPage.tsx:849`, `admin.ts:453-477`), בהנחה שנלחץ "Export Data" | הטקסט החדש אומר זאת במפורש. הלוגיקה לא משתנה |
| רק workspaces שהייתי חבר בהם | מוסבר רק ב-build ישן מ-v1.7.0 (`WorkspaceRepository.ts:52-56`). מ-v1.7.0 ומעלה פתוח | לא נוגע בזה. נדרשת משימה 2 |
| עשיתי כ-admin | מוסבר: `requireSuperAdmin` (`admin.ts:25`) | לא רלוונטי |
| במחשב אחר | פתוח, הגרסה לא ידועה | לא נוגע בזה. נדרשת משימה 2 |
| הטעיה בטקסט ("full JSON dump", "exact state") | מוסבר: הטקסט סותר את `admin.ts:477` | נפתר במשימה 1 |

## משימות

### 1. תיקון הטקסט ליד "Export Data"
- סוג: קוד
- מטרה: להחליף את הפסקה ב-`AdminPage.tsx:839-842` בנוסח מ-design.md. לא נוגעים בלוגיקה (שורות 843-854 ואילך).
- קבצים: `client/src/pages/AdminPage.tsx`.
- בדיקה: Grep על `full JSON dump`, `exact state` ו-`globals, and system configuration` ב-`client/src` לא מחזיר תוצאות. הפסקה החדשה אומרת "active workspace only" ומפנה ל-"Full System Backup". נבדק שאין בדיקות e2e שתלויות בטקסט הישן (ב-`tests/e2e/admin/admin-data-import-export.spec.ts` נעשה שימוש ב-`data-testid`, לא בטקסט). `tsc` של הלקוח עובר.

### 2. בדיקת הגרסה במחשב השני
- סוג: בדיקת אדם
- מטרה: לוודא שהמחשב השני רץ על v1.7.0 ומעלה (ddd2924).
- אם לא: לעדכן וליצור גיבוי חדש דרך Full System Backup.
- אם כן: הדיווח "רק workspaces שהייתי חבר בהם" נשאר לא מוסבר בקוד ויש לברר אותו בנפרד.
- בדיקה: האדם מדווח את הגרסה שרצה ואת תוצאת הגיבוי החדש.
