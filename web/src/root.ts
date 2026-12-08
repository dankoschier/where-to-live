import { CITIES } from "./cities";
import { lastCity } from "./core/switcher";

// The site root holds no map: it opens the city used last on this device, London the first time.
// A link with settings in its hash comes from when London was the whole site, so it goes to London.
const london = CITIES.find((c) => c.id === "london")!;
const city = location.hash ? london : (CITIES.find((c) => c.id === lastCity()) ?? london);
location.replace(city.path + location.hash);
