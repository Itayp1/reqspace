# תוכנית: העלאת חבר ל-Owner על ידי editor

תלות: משימה 1 לפני 2-4. משימה 5 אחרונה.

## 1. אישור הכלל מול האדם
- מטרה: לאשר שבשרת editor יכול להעלות חבר אחר ל-owner (לא את עצמו, לא owner קיים).
- קבצים: אין.
- בדיקה: תשובה מתועדת ב-design.md. אם "רק owner ו-superadmin", לבטל משימות 2 ו-3 ולהשאיר את הבדיקות בלבד.

## 2. שרת: כלל העלאה ל-owner
- מטרה: `PUT /api/workspaces/:id/members/:userId` מאפשר `role:'owner'` ל-editor בתנאים.
- קבצים: `server/src/routes/workspaces.ts:317-364` (הסרת `requireWorkspaceRole('owner')` לענף owner, בדיקה בתוך הפונקציה); `server/src/middleware/rbac.ts` לא משתנה.
- בדיקה: editor מעלה חבר ל-owner -> 200; editor מנסה לעצמו -> 403; editor מנסה לשנות owner קיים -> 403; editor מנסה ל-viewer/editor -> 403.

## 3. שרת: שמירה על owner אחרון
- מטרה: הגנת ה-409 נשארת ללא שינוי.
- קבצים: `server/src/routes/workspaces.ts:343-348`.
- בדיקה: הורדת owner אחרון מחזירה 409 גם כשהמבצע הוא owner.

## 4. UI: אפשרות Owner ל-editor
- מטרה: ה-select מופיע ל-editor, עם Owner בלבד לחברים שאינם owner.
- קבצים: `client/src/components/workspace/WorkspaceSettingsModal.tsx:372-397` (תנאי `isOwner` לענף הזה בלבד).
- בדיקה: בתור editor, `member-role-select` מופיע לחבר רגיל עם אפשרות Owner; לא מופיע לחבר שהוא owner.

## 5. בדיקות e2e
- מטרה: כיסוי הזרימה מקצה לקצה.
- קבצים: `tests/e2e/workspaces-rbac-share/app-shell.spec.ts` (ליד שורה 68) או `roles-permissions.spec.ts`.
- בדיקה: editor מעלה חבר ל-owner דרך ה-UI, והחבר רואה `myRole: owner`. להריץ את ה-spec הזה בלבד.
