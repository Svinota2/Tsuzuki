import { installStudio } from './atelier.js';
const key='tsuzuki.appearance.v1';
function read(){
  try {return JSON.parse(localStorage.getItem(key)) || {};} catch {return {};}
}
installStudio(read, value=>localStorage.setItem(key,JSON.stringify(value)));
