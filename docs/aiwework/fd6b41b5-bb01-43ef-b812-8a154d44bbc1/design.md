# עיצוב: הקצאת owner ב-WorkspaceSettingsModal

## מטרה

משתמש owner או superadmin צריך לראות את האפשרות Owner בבחירת התפקיד, ולא רק viewer/editor. מי שלא רשאי להקצות owner רואה את האפשרות מושבתת עם הסבר, ולא נעלמת. בחירת owner פותחת דיאלוג אישור בעברית. השרת נשאר מקור האמת לכלל "מי רשאי להקצות owner".

## ממצאים מהקוד

- `server/src/routes/workspaces.ts:51`: ל-superadmin נותנים `myRole: 'owner'` רק כשאין לו חברות ב-workspace. אם יש לו חברות editor או viewer, `myRole` הוא התפקיד שבחברות. ההשערה של rnd-1 על השורה הזו נכונה בחלקה, והיא לא אומתה בהרצה. [לא נבדק]
- `client/src/components/workspace/WorkspaceSettingsModal.tsx:175`: `isOwner = activeWorkspace?.myRole === 'owner'`. ה-UI לא מכיר את הכלל של superadmin.
- השרת מתיר superadmin בשורות `workspaces.ts:337` ו-`:375`, ובשורה `:254` (`!isSuperAdmin`). כלומר השרת והממשק לא מסכימים.
- ה-select של Owner מופיע בשורות 339 ו-392 של `WorkspaceSettingsModal.tsx`, בתוך בלוקים שמותנים ב-`isOwner`.
- ה-409 "Cannot demote/remove the last owner" קיים בשרת (`workspaces.ts:346`, `:387`). ה-UI לא מציג אותו בעברית.
- לא נמצא `docs/plan.md` בריפו. ההחלטה של architect-1 נרשמת כאן בינתיים. לא נוצר קובץ חדש מחוץ לתיקיית הפלט.

## החלטות

1. **superadmin נחשב admin לעניין הקצאת owner.** הסיבה: השרת כבר מתיר לו, ולכן ה-UI מתאים לשרת ולא הפוך. התשובה של האדם עדיין לא התקבלה, וההנחה הזו נשארת עד אישור. [הנחה]
2. **canAssignOwner מוחזר מהשרת** בתשובה של ה-workspace (ב-`GET` של הרשימה ובתגובה של `myRole`). הכלל נאכף רק בשרת. ה-UI לא משכפל אותו. קבועי תפקידים חדשים לא נוצרים, והרשימה `UserRole` / `VALID_ROLES` נשארת המקור.
3. **canAssignOwner נוסף רק אם השחזור מאשר פער.** אם השחזור מראה ש-superadmin רואה Owner, השינוי הזה לא נדרש.
4. **מצב מושבת עם הסבר** ב-select של Owner, לכל מי ש-`canAssignOwner` שלו false. ההסבר מוצג בטקסט גלוי עם `aria-describedby`, לא רק ב-`title`.
5. **דיאלוג אישור ברמת הרכיב**, בלי שכבה חדשה. התוכן בעברית, מסביר שהמשתמש יוכל להסיר את המקצה ולמחוק את ה-workspace. כפתור האישור ברור ואינו ברירת מחדל. ביטול הוא ברירת המחדל.
6. **הודעות בעברית** אחרי השינוי: הצלחה, ושגיאה גלויה כולל 409 של last owner עם הסבר מה לעשות (למשל: "הוסף קודם owner נוסף, ואז שנה את התפקיד").

## מה בחוץ

- שינוי בכללי ההרשאות של השרת מעבר ל-canAssignOwner.
- יצירת `docs/plan.md` אם אינו קיים (נבדק: לא קיים). ההחלטה נרשמת בתיקיית הפלט.
- שינוי ב-workspace personal ובמחיקה של workspace.
- תיקון של `isOwner` בשורה 175 לכל המקומות שאינם קשורים להקצאת owner.
- שאלות פתוחות: מי ראה את הבאג בפועל ובאיזה build. התשובה נדרשת לפני שינוי הקוד.
