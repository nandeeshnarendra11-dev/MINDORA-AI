# MINDORA AI Firebase Security Specification

## 1. Data Invariants
1. Every document under `/users/{userId}` and all subcollections belongs exclusively to `userId` (`request.auth.uid == userId`).
2. `uid` (on `/users/{userId}`) and `ownerId` (on every subcollection document) must strictly match `request.auth.uid` on create and remain immutable on update.
3. No unauthenticated user may read, list, create, update, or delete any user document or Storage object.
4. No authenticated user may read or modify another user's profile (PII isolation), notebooks, PDFs, chat threads, flashcards, quizzes, exam history, tasks, or activity.
5. All document IDs match `^[a-zA-Z0-9_\-]+$` with max length 128.
6. All strings and bounded lists enforce explicit `.size()` limits to prevent payload exhaustion.
7. `createdAt` is immutable and must equal `request.time` on create; `updatedAt` must equal `request.time` on create and update.
8. Completed exam records (`status == 'completed'`) cannot be downgraded back to `pending_evaluation`.
9. Firebase Storage files at `users/{userId}/documents/{fileName}` accept only `application/pdf` files up to 25 MB, strictly owned by `userId`.

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read of `/users/alice`.
2. Authenticated `bob` reading `/users/alice` (cross-user PII read).
3. Authenticated `bob` listing `/users/alice/notebooks`.
4. Authenticated `alice` creating `/users/alice/notebooks/nb1` with `ownerId: "bob"` (identity spoofing).
5. Authenticated `alice` creating `/users/alice` with extra shadow field `isAdmin: true`.
6. Authenticated `alice` updating `/users/alice/tasks/t1` with `ownerId: "bob"`.
7. Authenticated `alice` creating `/users/alice/tasks/t1` with a 10,000-character `title`.
8. Authenticated `alice` creating `/users/alice/documents/` with ID containing invalid chars / >128 chars.
9. Authenticated `alice` creating `/users/alice/exams/ex1` with spoofed `createdAt` timestamp (not `request.time`).
10. Authenticated `alice` updating a `completed` exam record back to `status: "pending_evaluation"`.
11. Authenticated `bob` uploading `evil.html` or a 50 MB PDF to `users/alice/documents/doc.pdf`.
12. Authenticated `alice` creating `/users/alice/notebooks/nb1` with `tags` array exceeding 12 items.
