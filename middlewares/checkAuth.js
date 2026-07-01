const admin = require("firebase-admin");

const checkAuth = async (req, res, next) => {

    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).send({ message: "Unauthorized: No token provided" });
    }

    const idToken = authHeader.split("Bearer ")[1];

    try {
        const decodedToken = await admin.auth().verifyIdToken(idToken);
        req.user = decodedToken;
        next();
    } catch (err) {
        console.log(err);

        return res
            .status(401)
            .send({ message: "Unauthorized: Invalid token", error: err.message });
    }
};
module.exports = checkAuth;