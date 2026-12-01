# עיצוב: העלאת חבר ל-Owner ב-Workspace Members

## מטרה

לאפשר למשתמש שאינו owner בworkspace להעלות חבר אחר ל-Owner, מתוך מסך Workspace Settings > Members. המקרה שהוביל לבקשה: משתמש הוסיף חבר ל-workspace, והוא רוצה שהחבר יהיה owner.

## ממצאים מהקוד

- `client/src/components/workspace/WorkspaceSettingsModal.tsx:372-397`: ה-select `member-role-select` כולל Viewer, Editor ו-Owner (שורה 392). הוא מופיע רק כש-`isOwner` (`myRole === 'owner'`, שורה 175), ולא לבעלים היחיד.
- `server/src/routes/workspaces.ts:317-364`: `PUT /:id/members/:userId` מוגבל ל-`requireWorkspaceRole('owner')`. תפקיד נמוך מקבל 403.
- `server/src/middleware/rbac.ts:49-50`: superadmin עובר כל בדיקת תפקיד.
- `server/src/repositories/WorkspaceRepository.ts:66`: יוצר workspace נכנס כ-owner. לכן משתמש "שיצר workspace" הוא owner בקוד הנוכחי. התשובה של האדם ("משתמש שאינו owner יצר workspace") לא מתיישבת עם זה, ולכן ההנחה להלן נדרשת לאישור.
- "admin" אינו תפקיד ב-workspace. התפקידים: `viewer | editor | owner` (`server/src/schemas/workspaces.schemas.ts:25,29,35`).
- השרת מונע הורדה של ה-owner האחרון (409, שורות 343-348).
- `tests/e2e/workspaces-rbac-share/app-shell.spec.ts:68` מכסה שינוי viewer -> editor, לא שינוי ל-owner.

## החלטות

1. **הכלל החדש:** editor (תפקיד לא-owner) יכול להעלות חבר אחר ל-owner. כלל זה מרחיב את ההרשאה הנוכחית, שמגבילה לבעלים בלבד.
2. **מגבלות:** editor לא יכול להעלות את עצמו; לא יכול לשנות או להוריד owner קיים; הגנת ה-owner האחרון (409) נשמרת.
3. **owner ו-superadmin** נשארים עם אותה הרשאה כמו היום.
4. **הרחבה לשרת:** `PUT /members/:userId` יאפשר `role: 'owner'` גם ל-editor, בתנאים שבסעיף 2. שאר השינויים (viewer/editor) נשארים owner בלבד.
5. **הרחבה ל-UI:** ה-select יופיע גם ל-editor, עם אפשרות Owner בלבד לחברים שאינם owner. צריך להסיר את התנאי `isOwner` רק עבור הפעולה הזו.
6. **הנחה לאישור:** שאלה נשלחה לאדם (לא חוסמת). אם התשובה "רק owner ו-superadmin", הכלל נשאר כמו היום, ורק הבדיקות בתוכנית נשארות.

## מה בחוץ

- תפקיד admin חדש ב-workspace.
- שינוי תפקיד ל-viewer או editor על ידי editor.
- הורדה של owner על ידי editor.
- שינויים ב-invite links או ב-invites ממתינים.
- הדף הציבורי (share).
