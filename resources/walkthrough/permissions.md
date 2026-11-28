# You stay in control

| Permission mode      | Behaviour                                                                        |
| -------------------- | -------------------------------------------------------------------------------- |
| **Manual** (default) | Asks before every file change and command.                                       |
| **Auto**             | Edits workspace files and runs commands it judges safe; asks for anything risky. |
| **Custom**           | Only actions matching your allow rules run without asking.                       |

Rules look like `run_command(npm test*)` or `edit_file(src/**)`. Secrets such as `.env` files always need your approval, and deny rules always win.
