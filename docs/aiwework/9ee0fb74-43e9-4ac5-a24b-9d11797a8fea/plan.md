# plan

נחשב מתוך הנחת יסוד: holds (AdminPage.tsx:840-849, admin.ts:453-477). פרטי ההצעה תוקנו: נוסף עניין ה-secrets (admin.ts:464-475) ושורת הייבוא 870.

## משימות

### 1. תיקון כותרת וטקסט
סוג: קוד
- מטרה: נוסח מדויק לקטע.
- קובץ: client/src/pages/AdminPage.tsx
  - שורה 838: `title="Export / Import Current Workspace"`.
  - שורות 840-841: הטקסט מ-design.md.
  - שורה 870: להחליף "collections, environments, and globals" ב-"collections and environments".
- בדיקה: בהרצת הקליינט הכותרת והטקסט מוצגים; `export-data-btn` ו-`import-data-input` עובדים; admin-data-import-export.spec.ts עובר (משתמש ב-testId).

### 2. בדיקה אנושית
סוג: בדיקת אדם
- מטרה: לוודא איזה כפתור נלחץ ובאיזו גרסה.
- אם נלחץ Full System Backup וחסרים workspaces, זו תקלה נפרדת (אחרי ddd2924 הקוד נותן את כולם, systemTransfer.ts:86-91) וצריך פרטים.

## טבלת פרטים
| פרט בדיווח | מצב |
|---|---|
| "לא ייצא את כל ה-workspaces" | מוסבר אם נלחץ Export Data; הטקסט המטעה מתוקן במשימה 1 |
| אם נלחץ Full System Backup | לא מוסבר, פתוח (משימה 2) |
| גרסה/מחשב | פתוח |
| "globals/מצב מדויק" בטקסט | מתוקן במשימה 1 |
