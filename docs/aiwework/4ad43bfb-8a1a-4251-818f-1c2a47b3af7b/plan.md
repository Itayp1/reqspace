# תוכנית משימות: הגדרת משתמש כ-Owner ב-UI

הערה: לפי `CLAUDE.md`, לא מריצים `pnpm install` בworktree. יש לחבר junction ל-`node_modules` מהתיקייה הראשית לפני כל הרצה (ראו `CLAUDE.md` שורות 14-22). הרצת הבדיקות מסומנת בכל משימה.

## 1. הכנה: junction ל-node_modules
- **מטרה:** לאפשר הרצת Playwright ב-worktree בלי להתקין מחדש.
- **קבצים:** אין שינוי בקבצי מוצר. נוצרים junctions: `node_modules`, `server\node_modules`, `client\node_modules` (git-ignored).
- **בדיקה:** `Test-Path node_modules`, `server\node_modules`, `client\node_modules` מחזירים True.

## 2. שחזור: בדיקת e2e שנכשלת (F2P, שלב 1)
- **תלות:** משימה 1.
- **מטרה:** בדיקה שמוכיחה את התקלה: בעלים מוסיף משתמש כ-Editor, משנה אותו ל-Owner, ומצפה ל-`member-role-text` עם `owner`.
- **קבצים:** `tests/e2e/workspaces-rbac-share/rbac.spec.ts` (הוספת טסט חדש לתיאור הקיים `RBAC Roles`), או קובץ חדש בתיקייה אם לא מתאים. נשתמש ב-`registerUser` ו-`apiAs` לפי הדפוס הקיים בקובץ.
- **בדיקה:** `pnpm exec playwright test tests/e2e/workspaces-rbac-share/rbac.spec.ts` נכשל עם שגיאת assertion (לא syntax/import). אם הוא עובר, מצמצמים את הבדיקה עד שהיא משחזרת את התקלה.

## 3. שחזור מול האדם: אישור התקלה
- **תלות:** משימה 2.
- **מטרה:** לוודא שהתקלה שנמצאה בשחזור היא זו שהאדם תיאר. אם לא, לעדכן את `design.md` לפני המשך.
- **קבצים:** `docs/aiwework/4ad43bfb-8a1a-4251-818f-1c2a47b3af7b/design.md` (עדכון אם צריך).
- **בדיקה:** ההנחה ב-design.md אושרה, או עודכנה בכתב.

## 4. תיקון מינימלי
- **תלות:** משימה 3.
- **מטרה:** לתקן רק את הנקודה שהשחזור מראה.
- **קבצים (מועמדים, לפי הקוד):** `client/src/components/workspace/WorkspaceSettingsModal.tsx` (תנאי ההצגה של `member-role-select` בשורה 373, רשימת האפשרויות בשורות 390-392, או העדכון אחרי השינוי בשורות 378-381). בשרת: `server/src/routes/workspaces.ts` (שורות 316-363) רק אם השחזור מראה שזו הסיבה.
- **בדיקה:** אין שינוי מעבר לתיקון. הבדיקה מהמשימה 2 עוברת (ראו משימה 5).

## 5. אימות התיקון (F2P, שלב 3)
- **תלות:** משימה 4.
- **מטרה:** להריץ שוב את הבדיקה משימה 2.
- **בדיקה:** `pnpm exec playwright test tests/e2e/workspaces-rbac-share/rbac.spec.ts` עובר.

## 6. רגרסיה ממוקדת (F2P, שלב 4)
- **תלות:** משימה 5.
- **מטרה:** לוודא שלא נשבר שום דבר בזרימת ההזמנה והחברים.
- **קבצים שנבדקים:** `tests/e2e/workspaces-rbac-share/workspace-invite-links.spec.ts` (הזמנה ותפקיד owner, שורות 53-123), `tests/e2e/workspaces-rbac-share/app-shell.spec.ts` (שינוי role לחבר, שורה 68), `tests/e2e/workspaces-rbac-share/workspace.spec.ts` (הסרת חבר, שורה 57).
- **בדיקה:** כל הבדיקות בקבצים האלה עוברות. לא מריצים את כל הסוויטה בלי אישור האדם (לפי `CLAUDE.md`).

## 7. קומיט
- **תלות:** משימה 6.
- **מטרה:** שמירה לפי כללי הפרויקט.
- **קבצים:** רק הבדיקה החדשה ושינויי התיקון (לא junctions).
- **בדיקה:** הודעת הקומיט בפורמט `fix(<BUG_ID>): <תיאור קצר>`. אם אין BUG_ID, לשאול את האדם.

## 8. דחיפה ל-dev (כשמסיימים את ה-worktree)
- **תלות:** משימה 7.
- **מטרה:** מיזוג ל-`dev` ודחיפה, לפי `CLAUDE.md`.
- **קבצים:** `package.json` (העלאת patch ב-`version`).
- **בדיקה:** `git show origin/dev:package.json` לפני ההעלאה; אחרי הדחיפה, הגרסה המקומית ו-`origin/dev` זהות, וה-Actions ירוק. `master` לא נדחף בלי בקשה מפורשת.
