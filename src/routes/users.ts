import { RequestHandler, Router } from 'express'

import usersController from '../controllers/users'

import verifyToken from '../middlewares/validate-token'

import verifyRole from '../middlewares/verifyRoles'

import ProfileBase from '../permissions/ProfileBase'

const usersRouter = Router()

usersRouter.get('/', verifyToken as RequestHandler, usersController.getAll as RequestHandler)
// Express 4 needs explicit forwarding for rejected async handlers.
const sessionRoute = (handler: typeof usersController.login): RequestHandler => (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  void handler(req, res).catch(next)
}
usersRouter.post('/login', sessionRoute(usersController.login))
usersRouter.get('/logout', sessionRoute(usersController.logout))
usersRouter.get('/refresh', sessionRoute(usersController.refreshToken))
usersRouter.post('/register', [verifyToken as RequestHandler, verifyRole(ProfileBase.users.create)], usersController.store as RequestHandler)
usersRouter.put('/soft-delete/:id', [verifyToken as RequestHandler, verifyRole(ProfileBase.users.deactivate)], usersController.changeIsActive as RequestHandler)
usersRouter.put('/:id', [verifyToken as RequestHandler, verifyRole(ProfileBase.users.edit)], usersController.update as RequestHandler)
usersRouter.put('/change-password/:id', [verifyToken as RequestHandler, verifyRole(ProfileBase.users.editOwnInfo)], usersController.changePassword as RequestHandler)
usersRouter.delete('/:id', [verifyToken as RequestHandler, verifyRole(ProfileBase.users.delete)], usersController.delete as RequestHandler)

// usersRouter.put("/recovery-password", usersController.recoverPassword);
// usersRouter.put('/new-password', usersController.newPassword)

export default usersRouter
