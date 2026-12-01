# עיצוב: בורר התפקיד owner בהגדרות ה-workspace

## מטרה

האדם דיווח שבבוררי התפקיד (הוספת חבר ושינוי תפקיד של חבר קיים) מוצגים רק viewer ו-editor, בלי owner. הקוד הנוכחי כבר מכיל את האפשרות owner בשני הבוררים, והשרת מתיר אותה. לכן המטרה בסבב הזה היא לשחזר את הבאג על dev כ-owner רגיל, לאתר את הסיבה אם הוא משוחזר, ולתקן אותה בלי להוסיף מנגנון הרשאות ב-UI. השרת נשאר מקור האמת היחיד להרשאות.

## החלטות

1. **שחזור לפני כל שינוי.** לפי ההצבעה (3 בעד, 0 נגד), לא מוסיפים owner לבוררים כי הוא כבר קיים. קודם משחזרים על dev כ-owner רגיל.
2. **השרת הוא מקור האמת.** אין לוגיקת הרשאות כפולה ב-UI. ממצאים שאומתו בקוד:
   - `server/src/routes/workspaces.ts:25`: `VALID_ROLES` כולל `owner`.
   - `server/src/routes/workspaces.ts:239` ו-`:320`: `requireWorkspaceRole('owner')` על הזמנת חברים ועל שינוי תפקיד.
   - `server/src/routes/workspaces.ts:346` ו-`:387`: החזרת 409 על הורדת ה-owner האחרון ועל הסרתו.
3. **הבורר ב-UI.** `client/src/components/workspace/WorkspaceSettingsModal.tsx:339` (הוספה) ו-`:392` (שינוי תפקיד) מכילים `Owner`. כל הבלוקים שמציגים בורר או עמודת פעולות מותנים ב-`isOwner` (`:175`, ובפועל `:351`, `:353`, `:364`, `:373`, `:398`). לא בדקתי את תחילת בלוק הטופס סביב `:320`.
4. **ה-`myRole` הוא נקודת הכשל הסבירה.** `server/src/routes/workspaces.ts:51` מחשב `myRole = member?.role ?? (isSuperAdmin ? 'owner' : isPublic ? 'viewer' : undefined)`. אם אין רשומת חבר ל-workspace, ולמשתמש אין super-admin, ה-`myRole` יהיה `undefined`. אז `isOwner` יהיה `false` והבוררים לא יוצגו. בנוסף, לפני שה-`activeWorkspace` נטען, ה-`myRole` חסר באותו מצב.
5. **שינוי תפקיד ל-owner מתבצע מיידית.** `WorkspaceSettingsModal.tsx:378-387`: ה-`onChange` שולח `PUT` מיד ואז `refreshMembers`, בלי דיאלוג אישור. זה אומת בקריאת הקוד. אישור בדפדפן עדיין נדרש בשחזור.
6. **איחוד `UserRole` בשרת.** `UserRole` מוגדר בשלושה קבצים: `server/src/middleware/rbac.ts:3`, `server/src/routes/workspaces.ts:6`, `server/src/routes/collections.ts:11`. גם `ROLE_RANK` מוגדר בשלושה מקומות: `rbac.ts:8`, `workspaces.ts:26`, `collections.ts:36`. האיחוד הוא שינוי בשרת בלבד, ולכן מותר, אבל הוא משימה נפרדת ולא חלק מתיקון הבאג.
7. **דיאלוג אישור לשינוי ל-owner הוא משימה נפרדת.** הוא נעשה רק אחרי שהשחזור מאשר שהשינוי מתבצע מיידית. ב-`ConfirmModal` (`WorkspaceSettingsModal.tsx:479`) לא נבדק מה הוא מציג. זה נשאר [לא נבדק].
8. **תהליך התיקון.** לפי `CLAUDE.md`: קודם בדיקת Playwright שנכשלת, אחר כך תיקון מינימלי בסיבה, הרצה חוזרת, רגרסיה רק על ה-specs שנגעו בשינוי, ו-commit בפורמט `fix(<BUG_ID>): ...`. בדיקה קיימת: `tests/e2e/workspaces-rbac-share/workspace-invite-links.spec.ts:108` (בורר owner ב-UI).

## מה בחוץ

- הוספת owner לבוררים או שינוי התצוגה שלהם, בלי שחזור.
- לוגיקת הרשאות חדשה ב-UI (כולל תנאים על `myRole` או super-admin שמסתירים אפשרויות).
- דיאלוג אישור ל-owner, אלא אם השחזור מאשר שהשינוי מיידי (ואז זו משימה נפרדת).
- איחוד `UserRole` ו-`ROLE_RANK` כחלק מתיקון הבאג. זו משימה נפרדת, בשרת בלבד.
- הרצת כל חבילת ה-e2e. לפי `CLAUDE.md` דורשת אישור מהאדם.
- Electron ו-master.
- ההנחה לגבי build או cache ישן היא השערה. היא תיבדק בשחזור.
