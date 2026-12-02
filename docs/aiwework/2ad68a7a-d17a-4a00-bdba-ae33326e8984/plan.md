# תוכנית

הנחת יסוד: מחזיקה (`holds`). ראו design.md.

## 1. תיקון כותרת, פסקה והודעת אישור
סוג: קוד
- מטרה: האזור מתאר workspace פעיל בלבד, ומפנה ל-Full System Backup.
- קובץ: `client/src/pages/AdminPage.tsx`
  - שורה 838: כותרת `Export / Import Active Workspace`.
  - שורות 839-842: הפסקה שב-design.md. אסור להזכיר system, globals, system configuration או כמה workspaces.
  - שורה 870: להסיר "globals" מהודעת האישור.
  - לא למחוק את הייבוא (855-873).
- בדיקה: grep ב-AdminPage.tsx מראה שאין "globals" ו-"system configuration" באזור; הטקסט כולל "Full System Backup"; ה-build של הלקוח עובר.

## 2. שם ה-workspace הפעיל ליד Export Data
סוג: קוד
- תלות: משימה 1 (אותו אזור).
- מטרה: להציג `activeWorkspace?.name` ליד `export-data-btn` (שורות 844-854). להשתמש ב-`useAuthStore` כפי שהקובץ כבר עושה; אם אין workspace, להציג "No active workspace".
- קובץ: `client/src/pages/AdminPage.tsx`
- בדיקה: אם יש בדיקות e2e/component ל-AdminPage, להוסיף או להרחיב בדיקה שה-`data-testid` החדש מציג את שם ה-workspace.

## 3. אימות בדפדפן
סוג: בדיקת אדם
- תלות: 1-2.
- לבדוק: אחרי החלפת workspace השם ליד הכפתור מתעדכן; הקובץ שיורד (`reqspace-export-<id>.json`) הוא של ה-workspace שמוצג; הכותרת והפסקה נראות נכון.

## 4. בירור המחשב האחר
סוג: בדיקת אדם
- לברר איזה כפתור נלחץ ואיזו גרסה ו-DB רצו. אם נלחץ Download encrypted backup וחסרים workspaces, לבדוק ב-`.rqsx` את `meta.counts.workspaces` ואת גרסת השרת וה-DB. זה מחוץ לתיקון הזה.
