# תמלול הישיבה



**architect-1**: הכפתור "Export Data" תחת "Export / Import System Data" מייצא רק את ה-workspace הפעיל, כי הוא קורא ל-`/api/admin/export/${workspaceId}` (client/src/pages/AdminPage.tsx:847-849). הטקסט לידו אומר "current workspace", אבל הכותרת "System Data" מטעה, ולכן כנראה זו לא תקלה ב-export עצמו. הייצוא של כל המערכת נמצא בפאנל "Full System Backup" שמעליו. הוא קורא ל-`/api/admin/system/export`, ו-`buildDump` עושה `findAll` על כל הטבלאות בלי סינון לפי חברות (server/src/utils/systemTransfer.ts:88-90).

מבנית יש כאן שני מנגנוני export עם שמות כמעט זהים ואחריות שונה, וה-UI לא מבדיל ביניהם. כדאי לשנות את השם והטקסט של הכפתור הראשון ל-"Export current workspace". לא בדקתי באיזה מהשניים השתמשת, והנחתי שזה "Export Data" לפי התיאור. לא בדקתי גם אם ה-endpoint של workspace בודק חברות, וזו שאלה לסקירת אבטחה.

**rnd-1**: לפי הקוד, ה-export של המערכת לא אמור לסנן לפי חברות: `buildDump` עושה `findAll({ raw: true })` על כל הטבלאות, כולל workspaces, בלי תנאי (server/src/utils/systemTransfer.ts:90), והנתיב ב-server/src/routes/admin.ts:425 קורא לו בלי פרמטר סינון. לכן מה שתיארת סותר את הקוד, והשערה סבירה היא שהשתמשת בייצוא אחר (ייצוא workspace או ייצוא של המשתמש) או שהפעלת את זה מול שרת או DB אחר במחשב השני. לא שחזרתי את זה ולא בדקתי את הלקוח, אז כדאי לוודא איזה כפתור לחצת, מול איזה שרת, ואם הקובץ באמת חסר workspaces או שרק לא נראו אחרי import ב-merge.

**uiux-1**: לפי הקוד, הייצוא עצמו לא מסנן לפי חברות: server/src/utils/systemTransfer.ts:90 מריץ findAll על כל הטבלאות, כולל workspaces, והנתיב ב-server/src/routes/admin.ts:421 לא מסנן לפי משתמש. לכן ייתכן שהקובץ מלא, והחוסר נראה רק בייבוא או בתצוגה. אם זה קרה אחרי ייבוא במחשב אחר, הבעיה כנראה שם, למשל במצב merge או בשיוך ל-workspaces. מבחינת UX, ב-SystemBackupPanel.tsx אין שום סיכום אחרי ההורדה (Toast של הצלחה בלבד, שורה 46), ולכן המשתמש לא יכול לוודא מה נכנס לקובץ. כדאי להציג ספירות לפי ישות (workspaces, collections וכו') ולהבהיר אם נבדק הקובץ או הייבוא.

**moderator**: הדובר הבא: architect-1

**architect-1**: רשימת כל המקומות בלקוח שמתאימים לדיווח, ורק אחד מהם קרוב למה שתואר. הכפתור "Export Data" תחת "Export / Import System Data" (client/src/pages/AdminPage.tsx:838-853) קורא ל-`GET /api/admin/export/${activeWorkspace._id}`. השרת מסנן שם לפי workspaceId (server/src/routes/admin.ts:453-460), כך שהוא מייצא רק את ה-workspace הפעיל. זה כנראה מה שהופעל, כי הכותרת "System Data" מטעה. ייצוא הגיבוי המלא, "Download encrypted backup" (client/src/components/admin/SystemBackupPanel.tsx:98), קורא ל-`POST /system/export` (admin.ts:421), ו-`buildDump` מייצא את כל הטבלאות בלי סינון (systemTransfer.ts:90). שאר ההתאמות לא קשורות: ייצוא קולקציה (CollectionExplorer.tsx:738), ייצוא סביבה (EnvironmentTabEditor.tsx:209) ו-Export Results (CollectionRunnerModal.tsx:688).

התיאור שלך מתאים ל-"Export Data". אם זה הכפתור שלחצת, ההתנהגות מכוונת ושם הכותרת הוא מה שמטעה. התיקון הקטן ביותר הוא לשנות את הכותרת והכפתור ל-"Export current workspace", בלי שכבות חדשות. אם לחצת על הגיבוי המוצפן ובכל זאת חסרים workspaces, זה באג אמיתי שדורש שחזור. אני לא יכול לדעת איזה כפתור לחצת. לא שחזרתי ולא בדקתי אם ה-endpoint של workspace מוגבל לחברות, וזו שאלה לאבטחה.

**moderator**: הדובר הבא: rnd-1

**rnd-1**: נבדק: `/export/:workspaceId` לא בודק חברות ב-workspace בכלל (admin.ts:453-460, אין שם בדיקת חברות), אבל כל הראוטר מוגן ב-`router.use(authenticate, requireSuperAdmin)` (admin.ts:25). לכן רק super-admin מגיע אליו, והוא יכול לייצא כל workspace לפי id גם אם אינו חבר בו. זה אינו פרצת אבטחה, ובכל מקרה אין קשר למה שדווח. הדיווח "רק workspaces שהייתי חבר בהם" מתיישב עם ייצוא של workspace אחד פעיל, ולא עם חברות. נשאר פתוח, ולא נבדק, איזה כפתור האדם לחץ. התיקון הקטן הוא שינוי טקסט הכותרת והכפתור, כפי ש-architect-1 הציע.

**moderator**: הדובר הבא: uiux-1

**uiux-1**: זה מאשר שההתנהגות מכוונת. "Export Data" ב-client/src/pages/AdminPage.tsx:838-854 מייצא רק את ה-workspace הפעיל, והטקסט בשורה 840 אומר "current workspace" אבל גם "full JSON dump" ו-"system configuration", וזה מטעה, כי הכותרת "System Data" מרמזת על כל המערכת. התיקון הקטן ביותר הוא שינוי טקסט בלבד: כותרת וכפתור ל-"Export current workspace", הסרת "full" ו-"system configuration" מהפסקה, והפניה לפאנל "Full System Backup" שמעליו לייצוא כל ה-workspaces. פרט שעדיין חסר: אם הכוונה הייתה לייצא את כל המערכת, האדם צריך להשתמש בפאנל הגיבוי המוצפן, ולא נבדק אם ה-workspace הפעיל היה אחד מאלה שהוא חבר בהם.

**moderator**: הדובר הבא: vote