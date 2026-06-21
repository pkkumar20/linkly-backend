const user = require("../../models/user");
const contact = require("../../models/contact");
const chat = require("../../models/chat");
const isMember = async (req, res, next) => {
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
        const memberIds = channel.members.map((m) => m._id._id.toString());
        const isMember = memberIds.includes(reqUser._id.toString());
        if (isAdmin === true || isOwner === true || isMember === true) {
            return next();
        } else {
            return res.status(400).json({
                sucess: false,
                message: "You are not member of this channel ",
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
module.exports = isMember;
