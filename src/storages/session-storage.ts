import createStorage from '../utils/create-web-storage'
import getWindowStorage from '../utils/get-window-storage'

export default createStorage(getWindowStorage('sessionStorage'))
