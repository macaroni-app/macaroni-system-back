import { Request, Response } from "express";
import { IUser } from "../models/users";
import { userService } from "../services/users";
import { UserPayload } from "../middlewares/validate-token";
import jwt from "jsonwebtoken";
import { createHash, randomUUID } from "crypto";

import bcrypt from "bcrypt";
// import transporter from "../helpers/mailer.js";

import {
  NOT_FOUND,
  INVALID_CREDENTIALS,
  MISSING_FIELDS_REQUIRED,
  INVALID_PASSWORD_LENGTH,
  DUPLICATE_RECORD,
  // INVALID_TOKEN
} from "../labels/labels";
import Role from "../models/roles";
import { UserType } from "../schemas/users";

const isProduction = process.env.NODE_ENV === "production";
const refreshCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: (isProduction ? "none" : "lax") as "none" | "lax",
  maxAge: 24 * 60 * 60 * 1000,
};
const refreshCookieClearOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: (isProduction ? "none" : "lax") as "none" | "lax",
};
const MAX_ACTIVE_REFRESH_TOKENS = Number(
  process.env.MAX_ACTIVE_REFRESH_TOKENS ?? 2,
);
const CONCURRENT_REFRESH_GRACE_SECONDS = Number(
  process.env.CONCURRENT_REFRESH_GRACE_SECONDS ?? 15,
);

const sanitizeRefreshTokensForUser = (
  refreshTokens: unknown,
  refreshTokenSecret: string,
  userId: string,
  userEmail: string,
): string[] => {
  const normalizedRefreshTokens = Array.isArray(refreshTokens)
    ? refreshTokens
    : typeof refreshTokens === "string" && refreshTokens.length > 0
      ? [refreshTokens]
      : [];

  const uniqueRefreshTokens = [
    ...new Set(
      normalizedRefreshTokens.filter(
        (token): token is string =>
          typeof token === "string" && token.length > 0,
      ),
    ),
  ];

  return uniqueRefreshTokens.filter((token) => {
    try {
      const decoded = jwt.verify(token, refreshTokenSecret) as UserPayload;
      return decoded?.id === userId && decoded?.email === userEmail;
    } catch {
      return false;
    }
  });
};

const keepMostRecentRefreshTokens = (
  refreshTokens: string[],
  refreshTokenSecret: string,
): string[] => {
  return refreshTokens
    .map((token) => {
      try {
        const decoded = jwt.verify(token, refreshTokenSecret) as jwt.JwtPayload;
        return {
          token,
          iat: typeof decoded.iat === "number" ? decoded.iat : 0,
        };
      } catch {
        return null;
      }
    })
    .filter((item): item is { token: string; iat: number } => item !== null)
    .sort((a, b) => b.iat - a.iat)
    .slice(0, MAX_ACTIVE_REFRESH_TOKENS)
    .map((item) => item.token);
};

const fingerprint = (token: string) => createHash("sha256").update(token).digest("hex");

function readRefresh(token: unknown) {
  if (typeof token !== "string") return null;
  try {
    const claims = jwt.verify(token, process.env.REFRESH_TOKEN_SECRET ?? "") as jwt.JwtPayload;
    return claims.id && claims.email ? claims : null;
  } catch {
    return null;
  }
}

function issueRefresh(user: IUser, parent?: string) {
  return jwt.sign({
    id: user.id, email: user.email,
    sid: parent ? readRefresh(parent)?.sid ?? fingerprint(parent) : randomUUID(),
    ...(parent && { previous: fingerprint(parent) }),
  }, process.env.REFRESH_TOKEN_SECRET ?? "", { expiresIn: "1d", jwtid: randomUUID() });
}

async function accessResponse(res: Response, user: IUser, refresh: string) {
  const role = await Role.findById(user.role);
  const accessToken = jwt.sign({
    firstName: user.firstName, lastName: user.lastName, email: user.email,
    id: user.id, role: role?.code,
  }, process.env.ACCESS_TOKEN_SECRET ?? "", { expiresIn: "15m" });
  res.cookie("jwt", refresh, refreshCookieOptions);
  return res.json({ accessToken, role: role?.code });
}

const invalidSession = (res: Response) => res.status(401).json({ code: "SESSION_INVALID" });
const retryLater = (res: Response) => res.status(503).json({ code: "SESSION_BUSY" });

const usersController = {
  getAll: async (req: Request, res: Response) => {
    const { id } = req.query;

    const filters = {
      $expr: {
        $and: [{ $eq: ["$_id", id] }],
      },
    };

    const users: IUser[] = await userService.getAll(
      id !== null && id !== undefined ? filters : {},
    );

    return res.status(200).json({
      status: 200,
      total: users.length,
      data: users,
    });
  },
  getOne: async (req: Request, res: Response): Promise<Response> => {
    const user: IUser = await userService.getOne({ _id: req.body.id });

    if (user === undefined || user === null) {
      return res.status(404).json({
        status: 404,
        message: NOT_FOUND,
      });
    }

    return res.status(200).json({
      status: 200,
      data: user,
    });
  },
  login: async (req: Request, res: Response): Promise<Response> => {
    const cookies = req.cookies;

    const foundUser = await userService.getOne({ email: req.body.email });

    if (foundUser === undefined || foundUser === null) {
      return res.status(404).json({
        status: 404,
        message: NOT_FOUND,
      });
    }

    const isValidPassword: boolean = await foundUser.isValidPassword(
      req.body.password,
    );

    if (!isValidPassword) {
      return res.status(404).json({
        status: 404,
        message: INVALID_CREDENTIALS,
      });
    }

    const refresh = issueRefresh(foundUser);
    const secret = process.env.REFRESH_TOKEN_SECRET ?? "";
    let user = foundUser;
    for (let attempt = 0; attempt < 4 && user; attempt++) {
      const valid = sanitizeRefreshTokensForUser(user.refreshToken, secret, String(user.id), user.email);
      const previous = cookies?.jwt;
      const oldSession = readRefresh(previous);
      const remaining = valid.filter(token => token !== previous &&
        !(oldSession && readRefresh(token)?.sid === (oldSession.sid ?? fingerprint(previous))));
      const next = keepMostRecentRefreshTokens([refresh, ...remaining], secret);
      if (await userService.replaceRefreshTokens(user, next)) return accessResponse(res, user, refresh);
      user = await userService.getOne({ _id: foundUser._id });
    }
    return retryLater(res);
  },
  refreshToken: async (req: Request, res: Response): Promise<Response> => {
    const token = req.cookies?.jwt;
    const claims = readRefresh(token);
    if (!claims) return invalidSession(res);
    for (let attempt = 0; attempt < 4; attempt++) {
      const user = await userService.getOne({ _id: claims.id, email: claims.email });
      if (!user) return invalidSession(res);
      const tokens: string[] = [].concat(user.refreshToken ?? []);
      if (!tokens.includes(token)) {
        const previous = fingerprint(token);
        const successor = tokens.find(candidate => {
          const next = readRefresh(candidate);
          return next?.previous === previous && typeof next.iat === "number" &&
            Math.floor(Date.now() / 1000) - next.iat <= CONCURRENT_REFRESH_GRACE_SECONDS;
        });
        return successor ? accessResponse(res, user, successor) : invalidSession(res);
      }
      const next = issueRefresh(user, token);
      if (await userService.replaceRefreshTokens(user, tokens.map(t => t === token ? next : t))) {
        return accessResponse(res, user, next);
      }
    }
    return retryLater(res);
  },
  logout: async (req: Request, res: Response): Promise<Response> => {
    const token = req.cookies?.jwt;
    const claims = readRefresh(token);
    if (claims) {
      const sid = claims.sid ?? fingerprint(token);
      for (let attempt = 0; ; attempt++) {
        const user = await userService.getOne({ _id: claims.id, email: claims.email });
        if (!user) break;
        const tokens: string[] = [].concat(user.refreshToken ?? []);
        const remaining = tokens.filter(t => t !== token && readRefresh(t)?.sid !== sid);
        if (remaining.length === tokens.length || await userService.replaceRefreshTokens(user, remaining)) break;
        if (attempt >= 3) return retryLater(res);
      }
    }
    res.clearCookie("jwt", refreshCookieClearOptions);
    return res.sendStatus(204);
  },
  store: async (req: Request, res: Response): Promise<Response> => {
    if (
      req.body.firstName === undefined ||
      req.body.firstName === null ||
      req.body.lastName === undefined ||
      req.body.lastName === null ||
      req.body.password === undefined ||
      req.body.password === null ||
      req.body.email === undefined ||
      req.body.password === null
    ) {
      return res.status(400).json({
        status: 400,
        isStored: false,
        message: MISSING_FIELDS_REQUIRED,
      });
    }

    if (req.body.password.length < 6) {
      return res.status(400).json({
        status: 400,
        isStored: false,
        message: INVALID_PASSWORD_LENGTH,
      });
    }

    const alreadyExist = await userService.getOne({ email: req.body.email });

    if (alreadyExist !== undefined && alreadyExist !== null) {
      return res.sendStatus(409);
    }

    const newUser = { ...req.body };

    // agregra roles
    if (req.body.role !== undefined && req.body.role !== null) {
      const foundRole = await Role.findOne({ _id: req.body.role });
      newUser.role = foundRole?._id;
    } else {
      const role = await Role.findOne({ code: 2001 });
      newUser.role = role?._id;
    }

    await userService.store(newUser);

    return res.status(201).json({
      status: 201,
      isStored: true,
    });
  },
  update: async (req: Request, res: Response): Promise<Response> => {
    if (
      req.body.firstName === undefined ||
      req.body.firstName === null ||
      req.body.lastName === undefined ||
      req.body.lastName === null
      // (req.body.password === undefined || req.body.password === null) ||
      // (req.body.email === undefined || req.body.email === null)
    ) {
      return res.status(400).json({
        status: 400,
        isStored: false,
        message: MISSING_FIELDS_REQUIRED,
      });
    }
    const { id } = req.params;

    const oldInforUser = await userService.getOne({ _id: id });

    if (oldInforUser?.email !== req.body?.email) {
      const alreadyExist: boolean = await userService.getOne({
        email: req.body.email,
      });

      if (alreadyExist) {
        return res.status(400).json({
          status: 400,
          isStored: false,
          message: DUPLICATE_RECORD,
        });
      }
    }

    // encriptamos
    // const jumps = await bcrypt.genSalt(10)
    // const hash = await bcrypt.hash(req.body.password, jumps)

    const updateUser = await userService.update(id, {
      ...req.body,
      updatedAt: new Date(),
      // password: hash
    });

    return res.status(201).json({
      status: 201,
      isUpdated: true,
      data: updateUser !== 0 ? id : null,
    });
  },
  changePassword: async (req: Request, res: Response): Promise<Response> => {
    if (req.body.password === undefined || req.body.password === null) {
      return res.status(400).json({
        status: 400,
        isStored: false,
        message: MISSING_FIELDS_REQUIRED,
      });
    }
    const { id } = req.params;

    const oldInforUser = await userService.getOne({ _id: id });

    if (oldInforUser === undefined || oldInforUser === null) {
      return res.status(404).json({
        status: 404,
        isStored: false,
        message: NOT_FOUND,
      });
    }

    // encriptamos
    const jumps = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(req.body.password, jumps);

    const updateUser = await userService.update(id, {
      password: hash,
      updatedAt: new Date(),
    });

    return res.status(201).json({
      status: 201,
      isUpdated: true,
      data: updateUser !== 0 ? id : null,
    });
  },
  changeIsActive: async (req: Request, res: Response): Promise<Response> => {
    const { id } = req.params;

    if (req.body.isActive === null || req.body.isActive === undefined) {
      return res.status(400).json({
        status: 400,
        isStored: false,
        message: MISSING_FIELDS_REQUIRED,
      });
    }

    const oldUser: UserType = await userService.getOne({ _id: id });

    if (oldUser === null || oldUser === undefined) {
      return res.status(404).json({
        status: 404,
        isUpdated: false,
        message: NOT_FOUND,
      });
    }

    if (oldUser.isActive === req.body.isActive) {
      const status = req?.body?.isActive === true ? '"Activo"' : '"Inactivo"';
      return res.status(404).json({
        status: 400,
        isUpdated: false,
        message: "Ya se encuentra en el estado " + status,
      });
    }

    const userUpdated = await userService.updateIsActive(id, req.body.isActive);

    return res.status(200).json({
      status: 200,
      isUpdated: true,
      data: userUpdated,
    });
  },
  delete: async (req: Request, res: Response): Promise<Response> => {
    const { id } = req.params;

    const userDeleted = await userService.delete(id);

    if (userDeleted === null || userDeleted === undefined) {
      return res.status(404).json({
        status: 404,
        isDeleted: false,
        message: NOT_FOUND,
      });
    }

    return res.status(200).json({
      status: 200,
      isDeleted: true,
      data: userDeleted,
    });
  },
  // recoverPassword: async (req, res) => {
  //   const { email } = req.body;

  //   if (!email) {
  //     return res.status(400).json({
  //       status: 400,
  //       message: MISSING_FIELDS_REQUIRED,
  //     });
  //   }

  //   const message =
  //     "Revisa el enlace enviado a tu correo para reestablecer tu contraseña";

  //   let verificationLink = `${process.env.BASE_URL_FRONT}/recovery-password/`;
  //   let emailStatus = "OK";

  //   const anUser = await userService.getOne({ email });

  //   if (!anUser) {
  //     return res.json({ message });
  //   }

  //   // dos partes: payload y el secret token
  //   // aca generamos el token
  //   const token = jwt.sign(
  //     {
  //       name: anUser.firstName + " " + anUser.lastName,
  //       id: anUser._id,
  //     },
  //     process.env.RESET_TOKEN_SECRET,
  //     { expiresIn: "5m" }
  //   );

  //   const userToUpdate = { ...anUser._doc };
  //   userToUpdate.resetToken = token;
  //   userToUpdate.updatedAt = new Date();

  //   await userService.update(anUser._id, userToUpdate);

  //   try {
  //     transporter
  //       .sendMail({
  //         from: `Finanzas Perfectas ${process.env.EMAIL_USER}`,
  //         to: req.body.email,
  //         subject: "Reestablecer contraseña",
  //         html: `
  //           <div>
  //             <h4>Reestablecer contraseña</h4>
  //             <p>Hace clic en el siguiente enlace para reestablecer la nueva contraseña</p>
  //             <a href=${verificationLink}${token}>Reestablecer contraseña</a>
  //           </div>
  //         `,
  //       })
  //       .then((res) => console.log(res))
  //       .catch((error) => console.log(error));

  //     return res.status(200).json({ message, info: emailStatus });
  //   } catch (error) {
  //     return res.status(400).json({ message: "Algo salió mal!" });
  //   }
  // },
  // newPassword: async (req: Request, res: Response): Promise<Response> => {
  //   if ((req.body.password === null && req.body.password === undefined) || (req.body.confirmPassword === null && req.body.confirmPassword !== undefined)) {
  //     return res.status(400).json({
  //       status: 400,
  //       isStored: false,
  //       message: MISSING_FIELDS_REQUIRED
  //     })
  //   }
  // const { token } = req.body

  // if (!token) {
  //   return res.status(401).json({
  //     status: 401,
  //     message: ACCESS_DENIED
  //   })
  // }

  // try {
  //   const verified = jwt.verify(token, process.env.RESET_TOKEN_SECRET)
  // } catch (error) {
  //   return res.status(400).json({
  //     status: 400,
  //     message: INVALID_TOKEN
  //   })
  // }

  // const user = await userService.getOne({ resetToken: token })

  // // encriptamos
  // const jumps = await bcrypt.genSalt(10)
  // const hash = await bcrypt.hash(req.body.password, jumps)

  // const updateUser = await userService.update(user._id, {
  //   password: hash,
  //   updatedAt: new Date()
  // })

  // return res.status(201).json({
  //   status: 201,
  //   isUpdated: true
  // })
  // }
};

export default usersController;
