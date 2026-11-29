import { createApp } from "vue";
import App from "./App.vue";
import { createPlatform } from "./platform";

createPlatform().then((platform) => createApp(App, { platform }).mount("#app"));
