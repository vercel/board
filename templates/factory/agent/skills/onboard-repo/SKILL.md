---
name: onboard-repo
description: "Bring a repo into the factory: give it a board channel of its own, with a pull request to this factory's own repo that says where the repo will show and what's left to do. Use when someone asks you to onboard, add, or start working on a repo."
---

# Onboard a repo

A repo's pull requests and issues come into the board once this factory's own repo maps it to a
channel, in `app/api/board/[[...path]]/channels.ts`. The channel shows in Slack once a person
mirrors it there, from the factory's page: the board runs the mirror itself, so it takes no code
and no pull request. Whoever asks for a repo wants to know where they'll see it, so work that out
first, and say it in the pull request and in the thread.

1. **Check the GitHub app is on it:** call setup_steps with `repo`. Don't ask `gh`: in a thread
   your GitHub access covers only repos already onboarded, so one that isn't never shows there,
   whether the app is on it or not. What `asked` says:
   - already onboarded: say where it shows, and stop.
   - `app: false`: say so and stop. Someone on the team adds the app to it, and the setup page
     links to where.
   - `app: null`: it couldn't be told. Go on, and say you couldn't confirm the app is on it.
2. **Pick its board channel:** `channel("<name>")`, a channel of its own under this factory's.
   `<name>` is the repo's name as a channel takes it: lowercase letters, digits, `-` and `_`.
3. **Map it** in `channels.ts`: `"<owner>/<repo>": channel("<name>")` in `repoChannels`, the
   repo written as GitHub writes it.
4. **Open the pull request** (the open-pr skill). Its title names the repo and where it will
   show: "Bring acme/web into project-factory/web". Its description says, each in a line:
   - where the repo's pull requests and issues will show: its board channel;
   - how to see them in Slack too, once it's merged and deployed: on the factory's home, press
     Slack's mark on the repo's row and name a Slack channel that Vercel's Slack app is in
     (`/invite @Vercel` there). Someone in that Slack channel then accepts it, with the command
     the page shows. They named a Slack channel when they asked: say that one;
   - what won't come in: pull requests and issues opened before it's merged.
5. **Reply in the thread** with the PR's link, where the repo will show, and what's left for
   them, in one short message. Mirroring a channel in Slack is a person's to ask for: you can't
   do it for them, so don't say you will.
6. **Once it's merged and deployed,** call setup_steps with `repo`: `asked` says where the repo
   shows, with `slack` naming its Slack channel once a mirror of it runs. Say the repo is in and
   where it shows, or what's still missing.
7. **Then see whether you can try your work in it,** without being asked, when nothing says
   how yet: the try-it skill. The repo's channel is where its services reach you. To start a
   thread of your own there, schedule yourself a message
   (`vb schedule <its channel> "<what you're going to do>" --in 1m`): your own messages wake
   you only when they're scheduled.
