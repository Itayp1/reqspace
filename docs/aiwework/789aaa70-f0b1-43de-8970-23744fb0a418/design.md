# עיצוב: ייצוא System Data חלקי?

## מטרה

אדמין ראה קובץ ייצוא שהכיל רק חלק מה-workspaces (לפי מה שמסר האדם, רק אלה שהוא חבר בהם). המטרה של הסבב: להוכיח או להפריך שהקובץ חלקי, ולהבין מאיפה הוא מגיע, לפני שמשנים קוד. לא משנים היקף ייצוא ולא מוסיפים שכבת סינון.

## ממצאים מהקוד (נבדקו בשלב זה)

- `server/src/utils/systemTransfer.ts:88-91`: `buildDump` עושה `findAll` על כל הטבלאות ב-`TABLES`, בלי סינון לפי חברות. `:98-99` בונה `meta.counts` ו-`meta.createdAt`.
- `server/src/routes/admin.ts:421`: `POST /system/export` קורא ל-`buildDump` ומחזיר קובץ מוצפן `.rqsx`.
- `server/src/routes/admin.ts:453`: `GET /export/:workspaceId` מייצא workspace אחד לפי ה-id בלבד, בלי סינון לפי משתמש. הפלט הוא JSON רגיל `{ workspace, collections, folders, requests, environments }` **בלי** `meta`.
- `client/src/pages/AdminPage.tsx:838`: הסקשן "Export / Import System Data". הכפתור `export-data-btn` (`:845`) עם הטקסט "Export Data" (`:853`) מנווט ל-`/api/admin/export/${activeWorkspace._id}` (`:849`). כלומר הוא מייצא **את ה-workspace הפעיל בלבד**, ולא את ה-system export. הטקסט שם ("full JSON dump ... system configuration", `:840`) לא תואם להתנהגות בפועל.
- `client/src/components/admin/SystemBackupPanel.tsx:39`: "Download encrypted backup" (`system-export-btn`, `:98`) קורא ל-`/admin/system/export`. הוא נמצא בסקשן נפרד "Full System Backup" (`AdminPage.tsx:834-836`).
- **סתירה לתמלול**: ההצבעה הניחה שהכפתור "Export System Data" קורא ל-system export. הקוד מראה שזה לא נכון: הכפתור שמתאים לשם הסקשן קורא ל-`admin.ts:453`. ה-system export נמצא בכפתור אחר.
- מספרי השורות של architect-1 (`admin.ts:421`, `admin.ts:453`, `systemTransfer.ts:88-91`) אומתו בקוד בשלב הזה.

## מסקנה לגבי ההשערה

1. קובץ עם `meta.counts.workspaces` הוא פלט של `buildDump` (system export, `.rqsx` מוצפן). קובץ JSON של ה-workspace אינו מכיל `meta` כלל. לכן אם יש לאדם קובץ עם `meta.counts`, הוא יצא מ-system export, ואז ההשערה "הכפתור הלא נכון" לא מסבירה אותו.
2. אם הקובץ הוא JSON בלי `meta`, הוא יצא מ-`admin.ts:453`, וההסבר לחלקיות הוא התנהגות מתוכננת של ה-endpoint, לא באג ב-`buildDump`.
3. `buildDump` לא מסנן לפי חברות בקוד. עד שמוכיחים שהספירה ב-DB שונה מהקובץ באותו שרת, אין הצדקה לשנות אותו.

## החלטות

- **לא משנים** את היקף הייצוא ולא מוסיפים סינון ב-route או ב-UI.
- **תיקון ב-`buildDump` רק אם** הספירה בקובץ נמוכה מספירת ה-DB באותו שרת ובאותו DB. אז התיקון יהיה ב-`buildDump` בלבד.
- **סיכום "יוצאו X workspaces" נדחה** עד אחרי הבדיקה. אם יאושר, יישען על `meta.counts` של התשובה של `/admin/system/export` בלבד, בלי מקור נתונים שני.
- **תשובת האדם (התקבלה אחרי כתיבת המסמך)**: "Export data בנחשב a". התשובה קצרה וחסרה: היא מציינת כפתור "Export Data" (קובץ JSON של workspace, `admin.ts:453`) ומחשב אחד בלבד (A). לא ברור מה נלחץ במחשב השני, ולא אם הקובץ ש-`meta.counts` נבדק בו יצא מכפתור זה. לפי הקוד, קובץ `Export Data` לא מכיל `meta` כלל, ולכן ההשוואה ל-`meta.counts.workspaces` לא יכולה להתבצע על הקובץ הזה. ההנחה שעבדנו עליה (system export, `.rqsx`) לא אושרה ולא נדחתה במפורש; מסתמך על הקוד בלבד.
- **תשובה נוספת (מחשב B)**: "import data". כלומר במחשב B לא בוצע ייצוא כלל, אלא ייבוא. הכפתור `import-data-input` (`AdminPage.tsx:847`, תחת "Export / Import System Data") שולח ל-`/admin/import/:workspaceId` (`AdminPage.tsx:873`/`:881`), כלומר ייבוא JSON של workspace, לא `/system/import` (`admin.ts:442`). לכן **אין במחשב B קובץ ייצוא שמכיל `meta.counts`**, והתשובה לא מאפשרת השוואה של מחשב B כפי שנשאל.
- **מה נשאר פתוח**: אין כרגע אף קובץ system export (`.rqsx`) מכל מחשב. ההשוואה הנדרשת דורשת ייצוא חדש של system export בכל מחשב דרך "Download encrypted backup", ואז ספירה של `meta.counts.workspaces` מול DB.
- **ההשלכה**: אם הקובץ של מחשב A הוא JSON של workspace, הסיבה לחלקיות היא ה-endpoint של הכפתור (התנהגות מתוכננת של `admin.ts:453`), לא `buildDump`. המשימה לא מתקנת את `buildDump` במקרה הזה.

## מה בחוץ

- שינוי היקף הייצוא של `/export/:workspaceId` או של `/system/export`.
- שכבת סינון לפי חברות, ב-route או ב-UI.
- שינוי ניסוח של הסקשן "Export / Import System Data" (נשאר כהצעה לאחר הבדיקה, לא כהחלטה).
- הרצת הבדיקות: לא בוצעה בסבב זה (אין Bash), ו-ה-DB והמחשבים לא נגישים לתכנון.
