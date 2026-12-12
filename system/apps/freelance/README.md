# freelance

Time tracking, clients, contracts, and monthly invoices for freelance work

## Mac menu bar timer (optional)

`menubar/freelance.5s.sh` is a SwiftBar/xbar plugin that starts and stops the timer from the Mac menu bar. It talks
to the app through `~/FreelanceTimer` on the Mac, which the `freelance-menubar` program reaches through Imbue
Studio's file access. To turn it on:

1. Install SwiftBar (or xbar) on the Mac and copy `menubar/freelance.5s.sh` into its plugin folder (make it executable).
2. In `system/supervisord.conf.d/freelance-menubar.conf`, set
   `environment=FREELANCE_MENUBAR_FOLDER="/Users/<your-mac-username>/FreelanceTimer"` -- an absolute path; `~/...`
   is rejected by the files API.
3. Allow the workspace to read and write that folder on the Mac when Imbue Studio asks, then
   `supervisorctl reread && supervisorctl update`.

With `FREELANCE_MENUBAR_FOLDER` unset, `freelance-menubar` logs one line and idles; the app works without it.
