# עיצוב: תיקון הטקסט ליד "Export Data"

## מטרה
הטקסט ב-`client/src/pages/AdminPage.tsx:839-842` מבטיח "full JSON dump of the current workspace, environments, collections, globals, and system configuration" ו"exact state". זה מטעה. הכפתור מייצא workspace פעיל אחד. מתקנים את הטקסט בלבד ומפנים ל-"Full System Backup" לגיבוי מלא.

## החלטות
- הלוגיקה של הייצוא לא משתנה.
- הטקסט החדש נשען רק על מה שהקוד עושה:
  - הכפתור שולח את `activeWorkspace` בלבד (`AdminPage.tsx:847-849`).
  - השרת מחזיר `{ workspace, collections, folders, requests, environments }` (`admin.ts:477`). אין שם globals או הגדרות מערכת.
  - משתני secret מרוקנים כברירת מחדל (`admin.ts:462-475`). הכפתור לא שולח `includeSecrets` (`AdminPage.tsx:849`), ולכן "exact state" אינו נכון.
  - הכותרת של הגיבוי המלא היא "Full System Backup (encrypted export / import)" (`AdminPage.tsx:834`). הוא נמצא באותו מסך, מעל הסעיף הזה.
- הנוסח המוצע (אנגלית, כמו שאר המסך; לא נמצא תרגום אחר, ל-"full JSON dump" יש מופע אחד בלבד):
  > Export Data downloads a JSON file of the active workspace only: its collections, folders, requests and environments. Secret variable values are left blank. It does not include other workspaces, users or system settings. To back up the whole system, use "Full System Backup" above.
- "users" ו"system settings" בנוסח נשענים על כך שה-dump מכיל רק את חמשת המפתחות ב-`admin.ts:477`. ה-implementer יאמת שוב מול הקוד לפני הכתיבה.
- `AdminPage.tsx:870` (הודעת האישור בייבוא) מזכירה "globals" ונשארת בחוץ. זה ממצא לבירור נפרד.
- בדיקת הגרסה במחשב השני היא משימת אדם. אם המחשב על v1.7.0 ומעלה (ddd2924), הדיווח על "רק workspaces שהייתי חבר בהם" נשאר לא מוסבר ויש לברר אותו בנפרד.

## מה בחוץ
- שינוי לוגיקת הייצוא או הייבוא.
- איחוד או שינוי שמות של שני מסלולי הייצוא. הבלבול בשמות לא נפתר מעבר לטקסט.
- שינוי הודעת האישור בייבוא (שורה 870).
- בדיקת הדפדפן ובדיקת 403 ב-API ישיר.
