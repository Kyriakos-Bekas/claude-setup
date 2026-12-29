# Local overlay

Copy this folder to `local/` (gitignored) to add packs and profiles that only exist on your machine:
work skills, project-specific sandbox domains, absolute paths.

    local/
      packs/<id>/pack.json     # same format as packs/
      profiles/<name>.json     # same format as profiles/

Local packs show in the picker with "(local)". `local/` can also be a separate private git
repository cloned in place.
