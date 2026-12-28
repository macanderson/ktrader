import { App } from "aws-cdk-lib"

import { platform } from "./platform"

const app = new App()
platform(app)
app.synth()
