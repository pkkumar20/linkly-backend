const user = require("../../models/user");
const contact = require("../../models/contact");
const chat = require("../../models/chat");
const checkisOwnerOrAdmin = async (req, res, next) => {
    try {
        const reqUser = await user.findOne({ fireBaseId: req.user.uid });

        const channelId = req.body.channelId;
        if (!channelId) {
            return res.status(400).json({
                sucess: false,
                message: "please probide id",
            });
        }
        const channel = await contact.findById(channelId);
        if (!channel) {
            return res.status(404).json({
                sucess: false,
                message: "Channel not found",
            });
        }

        const isOwner = channel.owner.toString() === reqUser._id.toString();
        const isAdmin = channel.admins.includes(reqUser._id);

        if (isAdmin === true || isOwner === true) {
            return next();
        } else {
            return res.status(400).json({
                sucess: false,
                message: "Only admin or owner can do it ",
            });
        }
    } catch (error) {
        console.log(error);
        return res.status(400).json({
            sucess: false,
            error,
        });
    }
};
module.exports = checkisOwnerOrAdmin;
