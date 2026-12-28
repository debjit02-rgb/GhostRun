import {registerActions as local} from '../site-actions.js'
export function registerActions(actions){
  local({register(definition){
    if(definition.effect==='read'){
      actions.register({...definition,availability:'bridge',callerOrigins:['*']})
    }
  }})
}
