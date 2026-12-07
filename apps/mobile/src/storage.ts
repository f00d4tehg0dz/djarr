import AsyncStorage from "@react-native-async-storage/async-storage";
import { StationStore } from "./stations";

export const stations = new StationStore(AsyncStorage);
