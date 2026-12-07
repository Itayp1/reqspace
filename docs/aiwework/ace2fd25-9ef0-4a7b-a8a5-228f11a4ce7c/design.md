# עיצוב: טוקן גישה אטום לסוכנים (REST + /mcp)

## מטרה

סוכן (למשל Claude) צריך להתחבר ל-reqspace בלי cookie של דפדפן. מוסיפים טוקן אטום וארוך-טווח, `Authorization: Bearer <token>`, שנשמר ב-DB כ-hash בלבד, עם תפוגה וביטול. הוא עובד מול ה-REST הקיים (`/api/*`) וגם מול endpoint חדש `/mcp` (Streamable HTTP) בתוך אותו שרת. הטוקן מקבל את ההרשאות החיות של היוצר: אותו `req.user` ולכן אותו RBAC. אין scope ואין super admin. המשתמש מנהל טוקנים בלשונית "טוקני גישה" ב-GlobalSettingsModal, וה-skill מסביר לסוכן איך להתחבר.

## ממצאים מהקוד (נתיב:שורה)

- `authenticate` קורא היום רק cookie: `server/src/middleware/auth.ts:156`. אין Bearer בשרת (Grep על `Bearer|authorization` ב-`server/src` מצא רק auth של בקשות משתמש ו-redact ב-`utils/errorReporter.ts:31-32`).
- `if (req.user) return next()` בשורה 137 מדלג על כל האימות. לכן ענף Bearer נכנס **בתוך** `authenticate` אחרי 137 ולפני 156, ולא כ-middleware נפרד.
- בדיקות שהענף חייב לעבור: `status === 'active'` (172) ו-`mustChangePassword` (205-207). רענון ה-cookie (196-203) לא רלוונטי לו.
- `/api/admin/*` נשען על `requireSuperAdmin` (`auth.ts:217-222`), לכן ענף Bearer דוחה `isSuperAdmin` במפורש.
- **תיקון להצעה מהישיבה:** "הטוקן נפסל בשינוי סיסמה" לא קורה מעצמו. `tokenVersion` עולה גם ב-logout (`routes/auth.ts:208-210`) וגם בשינוי סיסמה (`routes/auth.ts:309-316`), ולכן אי אפשר להשוות אליו: הטוקן היה מת גם ב-logout, בניגוד להחלטה. הסיבה היחידה לשינוי `tokenVersion` מלבד logout היא `change-password`, והיא גם המקום היחיד שמשנה `passwordHash` (Grep `passwordHash` ב-`routes/`: רק `routes/auth.ts:311`, ויצירות). הפתרון: ב-`change-password` מבטלים (`revokedAt` + `revokedReason='password_changed'`) את כל הטוקנים הפעילים של המשתמש.
- בדיקת Origin: `index.ts:257-266`, מחוברת ל-`/api` בלבד ובודקת רק מתודות שאינן GET/HEAD/OPTIONS. `/mcp` לא מכוסה. הבדיקה עוברת בקשה בלי Origin (סוכן לא שולח), ולכן לא פוגעת בסוכנים.
- `rateLimit` (`middleware/rateLimit.ts:18`): בזיכרון, אבל עם Redis כש-`REDIS_URL` מוגדר (שורות 26-29, 50-62). לכן הטענה "לא משותף בין מופעים" נכונה רק בלי Redis.
- תקדים לטבלת hash: `workspace_invite_links` עם sha256, `revokedAt`, `expiresAt` (`db/migrations/023-workspace-invite-links.ts`). משתמשים באותה תבנית (מיגרציה 025, מודל ב-`db/sql-models/index.ts`).
- GlobalSettingsModal (`client/src/components/common/GlobalSettingsModal.tsx:159-270`) הוא מסך גלילה אחד, **בלי לשוניות**. "לשונית" דורשת הוספת מנגנון לשוניות למודל.
- מחיקת משתמש עוברת דרך `UserDeletionRepository` / `CascadeRepository`: צריך למחוק גם את הטוקנים שלו.

## החלטות

1. **טוקן אטום, לא JWT עם scope/jti.** 32 בתים אקראיים, קידומת קבועה `rsp_`, נשמר sha256 בלבד. אין scope כי ההחלטה (מהאדם בישיבה) היא "כמו היוצר", וההרשאות נגזרות חי מ-`req.user` ו-`requireWorkspaceRole`, בלי עותק בטוקן.
2. **ענף Bearer ב-`authenticate`**: מוצא לפי hash, בודק `revokedAt`, `expiresAt`, משתמש פעיל, `mustChangePassword`, חוסם super admin. מעדכן `lastUsedAt` (לכל היותר פעם בדקה, כדי לא לכתוב ל-DB בכל בקשה). לא נוגע ב-cookie.
3. **קודי שגיאה** עם הודעה לסוכן: `TOKEN_INVALID`, `TOKEN_EXPIRED`, `TOKEN_REVOKED` (גם אחרי שינוי סיסמה, עם `reason`), `TOKEN_SUPERADMIN_FORBIDDEN`, `PASSWORD_CHANGE_REQUIRED`. ההודעות לא מכילות את הטוקן.
4. **ניהול טוקנים רק לסשן cookie**: POST/GET/DELETE תחת `/api/auth/access-tokens`. בקשה שהוזדהתה ב-Bearer נדחית ב-403, כך שטוקן לא יוצר ולא מבטל טוקנים. הערך מוחזר פעם אחת ביצירה.
5. **`/mcp`** (Streamable HTTP) מעל אותו `authenticate`, עם בדיקת Origin משותפת (מחלצים את הפונקציה מ-`index.ts:257-266` ומחברים גם ל-`/mcp`, בלי שכפול) ועם `rateLimit`. כלי ה-MCP הם לקוח דק מעל פעולות ה-REST הקיימות ומשתמשים ב-`req.user` של הבקשה, בלי שכבת הרשאות משלהם.
6. **UI**: לשונית "טוקני גישה" (טבלה: שם, יצירה, תפוגה, שימוש אחרון, מצב), טופס עם שם חובה ותפוגה 7/30/90 ימים (ברירת מחדל 30, בלי "ללא תפוגה"), הצגה חד-פעמית עם העתקה ואישור "שמרתי", בלי סגירה בלחיצה מבחוץ, כתובת MCP עם placeholder, ביטול דרך `ConfirmModal`, מצבי ריק/טעינה/שגיאה, מקלדת, RTL עם `dir=ltr` לערך. הטקסט צריך לומר רק מה שהקוד מקיים: הטוקן מקבל את ההרשאות הנוכחיות של היוצר, לא כולל ניהול-על, ומתבטל בשינוי סיסמה ולא ב-logout.
7. **Skill** `.claude/skills/reqspace-agent/SKILL.md` (frontmatter `name`/`description`, כמו שאר ה-skills בתיקייה) שמסביר חיבור ל-`/mcp` ומה לעשות בכל קוד שגיאה.

## לא נבדק (חוסם בנייה של חבילת ה-mcp וה-skill, לא של הטוקן)

גרסת `@modelcontextprotocol/sdk`, רישיון, תמיכת Streamable HTTP ושילוב ב-Express הקיים. אין תלות כזו כיום בפרויקט (אין ב-`package.json`, לפי הישיבה). דורש רשת. היסטוריית git לא נבדקה (אין כלי git). סריקת הלוגים שנעשתה בישיבה היא regex בלבד ולכן חלקית.

## מה בחוץ

- scope או טוקן לקריאה בלבד; JWT עם jti.
- טוקן עם הרשאות super admin או גישה ל-`/api/admin/*`.
- ביטול טוקן ב-logout.
- rate limit משותף בין מופעים מעבר למה ש-`REDIS_URL` נותן היום.
- ייצוא/ייבוא של טוקנים (הטבלה לא נכללת בייצוא workspace).
- התקנה/הפצה של ה-skill מחוץ לריפו.
