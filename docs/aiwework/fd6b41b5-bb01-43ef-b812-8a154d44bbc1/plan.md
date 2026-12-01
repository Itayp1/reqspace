# תוכנית משימות: הקצאת owner

סדר הביצוע הוא סדר המשימות. המשימה 1 קודמת לכל קוד. המשימה 2 היא תנאי לכל שינוי קוד.

## 1. שחזור הבאג
- מטרה: לברר איזה משתמש ובאיזה build ראה רק viewer/editor, ולאמת את ההשערה על `workspaces.ts:51`.
- קבצים: `server/src/routes/workspaces.ts` (לקריאה), `client/src/components/workspace/WorkspaceSettingsModal.tsx` (לקריאה).
- בדיקה: תיעוד בתוך design.md של המקרה שנמצא (superadmin עם חברות editor/viewer, או אחר). אם superadmin רואה Owner, לסמן שאין פער ולדלג על משימה 3.
- תלות: אין.

## 2. תיעוד ההחלטה על superadmin
- מטרה: לתעד ב-docs/plan.md (אם לא קיים, ליצור אותו בשלב הביצוע) אם superadmin נחשב admin להקצאת owner.
- קבצים: `docs/plan.md`.
- בדיקה: הקובץ מכיל שורה מפורשת עם ההחלטה ותאריך, ותואם את design.md.
- תלות: משימה 1.

## 3. canAssignOwner בשרת (רק אם השחזור מאשר פער)
- מטרה: להחזיר ל-client `canAssignOwner` בתשובת ה-workspace, מחושב מהכלל בשרת בלבד.
- קבצים: `server/src/routes/workspaces.ts` (שורות 51 ו-GET), `server/src/schemas/workspaces.schemas.ts` (אם צריך טיפוס תגובה). לא להוסיף קבועי תפקידים חדשים.
- בדיקה: בדיקת שרת. owner מחזיר true. superadmin מחזיר true. editor ו-viewer מחזירים false.
- תלות: משימות 1 ו-2.

## 4. מצב מושבת עם הסבר ב-UI
- מטרה: ב-WorkspaceSettingsModal, האפשרות Owner מושבתת עם הסבר גלוי למי שלא רשאי.
- קבצים: `client/src/components/workspace/WorkspaceSettingsModal.tsx` (שורות 339 ו-392).
- בדיקה: בדיקת e2e שהאפשרות קיימת ומושבתת, ושההסבר מופיע בטקסט. תווית נגישה תקינה. ניווט מקלדת עובר דרך הבחירה.
- תלות: משימה 3.

## 5. דיאלוג אישור ל-owner
- מטרה: בחירה ב-owner פותחת דיאלוג אישור בעברית, ברמת הרכיב.
- קבצים: `client/src/components/workspace/WorkspaceSettingsModal.tsx`.
- בדיקה: הדיאלוג מופיע לפני השמירה. כפתור האישור אינו ברירת מחדל. ביטול סוגר בלי לשמור.
- תלות: משימה 4.

## 6. הודעות הצלחה ושגיאה בעברית
- מטרה: הודעת הצלחה אחרי השינוי, ושגיאה גלויה כולל 409 של last owner עם הסבר מה לעשות.
- קבצים: `client/src/components/workspace/WorkspaceSettingsModal.tsx`.
- בדיקה: הודעת 409 מוצגת בעברית ומסבירה לעשות owner נוסף לפני השינוי.
- תלות: משימה 5.

## 7. בדיקות ו-RTL ומובייל
- מטרה: בדיקות לתרחישי owner, superadmin ושאינו מורשה. בדיקת תצוגה ב-RTL ובמובייל.
- קבצים: `tests/e2e/workspaces-rbac-share/` (קובץ חדש או הרחבה של קיים).
- בדיקה: שלושת התרחישים עוברים. בדיקה ויזואלית ב-RTL ובמובייל.
- תלות: משימות 3 עד 6.
