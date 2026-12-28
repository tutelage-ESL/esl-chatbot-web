# Owner feedback, part two: frontend tasks for Rekar

From the owner's PDF of 2026-12-15. Checked against `r3k4r/esl-chatbot-web` at `0895539` and the live site.
The numbers are the owner's. No backend change is needed for any of these.

## Bugs

- [ ] **#4 Students can't scroll a long announcement.** In `pages/dashboard/classes/[id]/index.vue` the tabs card is
      `dash-card flex-1 overflow-hidden`. It shrinks to the space left and cuts off the rest, and the page has nothing
      to scroll. Replace `flex-1` with `flex-[1_0_auto]`. This fixes every tab. (Tested in a small page with the same layout.)
- [ ] **#16 The other language is missing in the phone menu.** The list opens off the screen edge (73 px to the left in
      English, to the right in Kurdish) because `LanguageSwitcher.vue` always uses `inset-e-0`. Add an `align` prop and
      use `inset-s-0` when it is inside `Navbar/Menu.vue`.
- [ ] **#5 "How it works" is cut off at 100% zoom on laptops.** The timeline needs a page area at least 820 px high; a
      1366×768 laptop has about 650. The heading covers the top card and the step bar falls off the bottom. Quick fix in
      `Pages/Home/HowItWorks.vue`: show the vertical list on short screens too.
      ```ts
      const wide = useMediaQuery('(min-width: 1024px) and (min-height: 820px)')
      ```
- [ ] **#9 An admin has to log in again after a refresh.** Not reproduced, but this is the likely cause: when `/auth/me`
      gets no answer (429, 5xx, timeout), `fetchUser` in `stores/auth.ts` keeps the tokens but sets
      `isAuthenticated = false` and `isCheckedUser = true`, so the route middleware sends a signed-in user to `/signin`.
      Treat "no answer" as unknown: don't redirect on the server, and let the browser check again.
      ```ts
      // stores/auth.ts, fetchUser: the "no answer" branch
      this.isCheckedUser = false

      // middleware.global.ts, before the requiresAuth redirect
      if (import.meta.server && !authStore.isCheckedUser) return
      ```
      Check that dashboard pages render without a user for that moment. The API still checks every role itself.
      Being away longer than the refresh token's life still means a new login. That is intended.

## Small changes

- [ ] **#1 Log in first.** Signed-out visitors get only a sign-up button in `Navbar.vue` (desktop and phone), `Hero.vue`
      and `FinalCta.vue`. Make **Log in** (`/signin`) the main button and keep sign-up as the second one.
- [ ] **#6 Clearer words than "vocabulary SRS".** For example "Smart flashcards". Write the plan features for students, not
      developers ("Gemini 2.5 Flash AI", "Priority voice TTS" say nothing to them). Places: `pricing` in
      `i18n/locales/en.json` and `ku.json`, `PLAN_META` in `common/types/subscription-types.ts`,
      `Classes/AssignVocabularyModal.vue`.
- [ ] **#14 Achievement badges.** Move `AchievementGrid` to the top of `pages/dashboard/goals.vue` and make it livelier.
- [ ] **#15 Billing at the bottom of the menu.** Pin it to the bottom of `DashboardSidebar.vue`, away from the learning links.

## Waiting on the owner

- **#2** Natural Kurdish for the public pages (`ku.json`, 464 strings).
- **#3** Kurdish text for the dashboard guide (`common/data/guide-steps.ts`, 26 steps).
- **#12** A Kurdish demo video for `DemoVideoDialog.vue`.

## Don't start yet: new features, still to be agreed

- **#8** Teacher goals with a "Mark as done" for the teacher. Needs backend work too, and both must go live together.
- **#15** The full dashboard redesign.
- **#12** Kurdish payment pages (the dashboard has no translations at all today).
- **#3** Arabic.
- **#11** Daily practice reminders.
